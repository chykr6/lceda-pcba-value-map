import type { ElectricalKind } from './label';
import { compareDesignator } from './filter';
import { electricalValue, isGeneric, isLcsc, pick, VALUE_FIELD_KEYS } from './label';

export type { ElectricalKind } from './label';

export type ProgressState = 'none' | 'open' | 'partial' | 'done';
export type GroupKind = ElectricalKind | 'part' | 'missing';

export interface GroupSource {
	id: string;
	designator: string;
	name: string;
	mpn: string;
	other: Record<string, string>;
}

export interface GroupIdentity {
	key: string;
	label: string;
	batchable: boolean;
	kind: GroupKind;
}

export interface PlacementProgress {
	placeable: number;
	placed: number;
	state: ProgressState;
}

export interface GroupMember {
	id: string;
	designator: string;
	layer: number;
	dnp: boolean;
	placed: boolean;
	groupKey: string;
	groupLabel: string;
	batchable: boolean;
}

export interface ValueGroup {
	key: string;
	label: string;
	batchable: boolean;
	total: number;
	top: number;
	bottom: number;
	placeable: number;
	placed: number;
	dnp: number;
	ids: string[];
}

const PLACEHOLDER = /^(?:dnp|dni|nc|n\/a|n\.a\.|不贴|不贴装|空贴|不焊|无|none|null|-+|\?+|tbd)$/i;

/**
 * 分组键来自原始值、型号和位号类别，不用显示文字，也不看手工改过的标签。
 * 阻容感键包含类别、规范化电学值和额定电压/功率/电流。
 * 缺值器件各自成组，不能批量打勾。
 */
export function componentIdentity(source: GroupSource): GroupIdentity {
	const value = pick(source.other, VALUE_FIELD_KEYS);
	const electrical = electricalValue(source, value);
	if (electrical) {
		const { hint, ratings } = electrical;
		const category = hint === 'auto' ? electrical.kind : hint;
		const split = category !== electrical.kind;
		const key = split
			? `${category}|${electrical.kind}|${canonSi(electrical.si)}|${ratings.join(',')}`
			: `${electrical.kind}|${canonSi(electrical.si)}|${ratings.join(',')}`;
		const base = formatElectrical(electrical.kind, electrical.si);
		const marked = split ? `${base}（${category}类位号）` : base;
		return {
			key,
			label: ratings.length ? `${marked} ${ratings.join(' ')}` : marked,
			batchable: true,
			kind: electrical.kind,
		};
	}

	const named = specificText([source.mpn, value, source.name]);
	if (named) {
		const token = named.replace(/\s+/g, ' ').trim().toUpperCase();
		return {
			key: `part|${token}`,
			label: token,
			batchable: true,
			kind: 'part',
		};
	}

	return {
		key: `missing:${source.id}`,
		label: source.designator.trim() || source.id,
		batchable: false,
		kind: 'missing',
	};
}

export function effectiveDnp(componentDnp: boolean, override: { dnp?: boolean } | undefined): boolean {
	return typeof override?.dnp === 'boolean' ? override.dnp : componentDnp;
}

export function isManual(override: {
	text?: string;
	dnp?: boolean;
	labelRotation?: 0 | 90;
	offsetX?: number;
	offsetY?: number;
	fontSize?: number;
} | undefined): boolean {
	if (!override)
		return false;
	return typeof override.text === 'string'
		|| typeof override.dnp === 'boolean'
		|| override.labelRotation !== undefined
		|| (typeof override.offsetX === 'number' && override.offsetX !== 0)
		|| (typeof override.offsetY === 'number' && override.offsetY !== 0)
		|| typeof override.fontSize === 'number';
}

export function placementProgress(parts: readonly { dnp: boolean; placed: boolean }[]): PlacementProgress {
	let placeable = 0;
	let placed = 0;
	for (const part of parts) {
		if (part.dnp)
			continue;
		placeable += 1;
		if (part.placed)
			placed += 1;
	}
	return { placeable, placed, state: progressState(placeable, placed) };
}

export function progressState(placeable: number, placed: number): ProgressState {
	if (placeable <= 0)
		return 'none';
	if (placed <= 0)
		return 'open';
	if (placed >= placeable)
		return 'done';
	return 'partial';
}

export function groupCheckVisual(placeable: number, placed: number): { checked: boolean; indeterminate: boolean; state: ProgressState } {
	const state = progressState(placeable, placed);
	return {
		state,
		checked: state === 'done',
		indeterminate: state === 'partial',
	};
}

export function progressLabel(progress: PlacementProgress): string {
	if (progress.state === 'none')
		return '无可贴器件';
	if (progress.state === 'done')
		return `全部完成 ${progress.placed}/${progress.placeable}`;
	if (progress.state === 'partial')
		return `部分完成 ${progress.placed}/${progress.placeable}`;
	return `未开始 ${progress.placed}/${progress.placeable}`;
}

export function groupCountLabel(group: ValueGroup): string {
	const place = group.placeable === 0 ? '无可贴' : `${group.placed}/${group.placeable} 已贴`;
	return `全板 ${group.total} · 顶 ${group.top} / 底 ${group.bottom} · ${place}`;
}

export function buildValueGroups(parts: readonly GroupMember[]): ValueGroup[] {
	const map = new Map<string, ValueGroup & { designators: string[] }>();
	for (const part of parts) {
		let group = map.get(part.groupKey);
		if (!group) {
			group = {
				key: part.groupKey,
				label: part.groupLabel,
				batchable: part.batchable,
				total: 0,
				top: 0,
				bottom: 0,
				placeable: 0,
				placed: 0,
				dnp: 0,
				ids: [],
				designators: [],
			};
			map.set(part.groupKey, group);
		}
		if (group.label !== part.groupLabel || group.batchable !== part.batchable)
			throw new Error(`分组键 ${part.groupKey} 的标签或批量标记不一致`);
		group.total += 1;
		if (part.layer === 2)
			group.bottom += 1;
		else
			group.top += 1;
		if (part.dnp) {
			group.dnp += 1;
		}
		else {
			group.placeable += 1;
			if (part.placed)
				group.placed += 1;
		}
		group.ids.push(part.id);
		group.designators.push(part.designator);
	}

	const groups = [...map.values()];
	for (const group of groups) {
		const order = group.ids.map((id, index) => ({ id, designator: group.designators[index] ?? '' }));
		order.sort((a, b) => compareDesignator(a.designator, b.designator));
		group.ids = order.map(item => item.id);
	}
	groups.sort((a, b) => {
		if (a.batchable !== b.batchable)
			return a.batchable ? -1 : 1;
		const byLabel = compareDesignator(a.label, b.label);
		if (byLabel !== 0)
			return byLabel;
		return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
	});
	return groups.map((group) => {
		const { designators: _designators, ...rest } = group;
		return rest;
	});
}

/** 只高亮当前图纸上画出来的同值元件。底/顶层视图不会点亮另一面。 */
export function highlightTargets(
	parts: readonly { id: string; groupKey: string; onSheet: boolean }[],
	groupKey: string | null,
): string[] {
	if (!groupKey)
		return [];
	return parts.filter(part => part.groupKey === groupKey && part.onSheet).map(part => part.id);
}

function specificText(candidates: string[]): string {
	for (const candidate of candidates) {
		const text = candidate.replace(/\s+/g, ' ').trim();
		if (!text || isGeneric(text) || isLcsc(text) || PLACEHOLDER.test(text))
			continue;
		return text;
	}
	return '';
}

export function canonSi(value: number): string {
	if (!Number.isFinite(value))
		throw new Error('电学值不是有限数字');
	const abs = Math.abs(value);
	if (abs < 1e-18)
		return '0';
	let exp = Math.floor(Math.log10(abs));
	let mant = abs / 10 ** exp;
	mant = Math.round(mant * 1e6) / 1e6;
	if (mant >= 10) {
		mant /= 10;
		exp += 1;
		mant = Math.round(mant * 1e6) / 1e6;
	}
	const body = trimPlain(mant);
	return exp === 0 ? body : `${body}e${exp}`;
}

function formatElectrical(kind: ElectricalKind, si: number): string {
	if (si === 0 && kind === 'R')
		return '0R';
	const scales = kind === 'R'
		? [
				{ min: 1e6, div: 1e6, suffix: 'M' },
				{ min: 1e3, div: 1e3, suffix: 'K' },
				{ min: 1, div: 1, suffix: 'Ω' },
				{ min: 0, div: 1e-3, suffix: 'mΩ' },
			]
		: kind === 'C'
			? [
					{ min: 1e-3, div: 1e-3, suffix: 'mF' },
					{ min: 1e-6, div: 1e-6, suffix: 'uF' },
					{ min: 1e-9, div: 1e-9, suffix: 'nF' },
					{ min: 0, div: 1e-12, suffix: 'pF' },
				]
			: [
					{ min: 1, div: 1, suffix: 'H' },
					{ min: 1e-3, div: 1e-3, suffix: 'mH' },
					{ min: 1e-6, div: 1e-6, suffix: 'uH' },
					{ min: 0, div: 1e-9, suffix: 'nH' },
				];
	let chosen = scales[scales.length - 1]!;
	for (const scale of scales) {
		if (Math.abs(si) >= scale.min) {
			chosen = scale;
			break;
		}
	}
	return `${trimPlain(si / chosen.div)}${chosen.suffix}`;
}

function trimPlain(value: number): string {
	const text = value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
	return text === '-0' ? '0' : text;
}
