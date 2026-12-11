import type { PartOverride, Side } from './model';

export type BatchBy = 'value' | 'footprint';

export type BatchScope = 'current-side' | 'board';

/** 只发送用户明确选择修改的字段；空文字也可以是一次有意清空。 */
export function batchChanges(input: { changeText: boolean; text: string; changeDnp: boolean; dnp: boolean }): Pick<PartOverride, 'text' | 'dnp'> {
	return {
		...(input.changeText ? { text: input.text } : {}),
		...(input.changeDnp ? { dnp: input.dnp } : {}),
	};
}

export interface FootprintSource {
	id: string;
	footprint: string;
	footprintUuid?: string;
	footprintLibraryUuid?: string;
}

export interface FootprintIdentity {
	key: string;
	label: string;
	batchable: boolean;
}

export interface BatchPart {
	id: string;
	layer: number;
	hidden: boolean;
	groupKey: string;
	batchable: boolean;
	footprintKey: string;
	footprintBatchable: boolean;
}

export interface BatchQuery {
	by: BatchBy;
	key: string;
	scope: BatchScope;
	includeHidden: boolean;
	side: Side;
}

export interface BatchDescription {
	ids: string[];
	top: number;
	bottom: number;
	otherSide: number;
	hiddenSkipped: number;
	summary: string;
}

/**
 * 同封装只认宿主封装 UUID。没有 UUID 时每颗单独成组，不按显示名合并。
 */
export function footprintIdentity(source: FootprintSource): FootprintIdentity {
	const uuid = source.footprintUuid?.trim() ?? '';
	const library = source.footprintLibraryUuid?.trim() ?? '';
	const name = source.footprint.trim();
	if (!uuid) {
		return {
			key: `fp-unbound:${source.id}`,
			label: name ? `${name}（无封装编号，不按名称合并）` : '无封装编号',
			batchable: false,
		};
	}
	return {
		key: library ? `fp:${library}:${uuid}` : `fp:${uuid}`,
		label: name || uuid,
		batchable: true,
	};
}

/** 批量目标按稳定身份和显式范围计算。列表筛选不参与。 */
export function describeBatch(parts: readonly BatchPart[], query: BatchQuery): BatchDescription {
	const matched = parts.filter(part => identityKey(part, query.by) === query.key);
	const chosen = matched.filter(part => included(part, query));
	let top = 0;
	let bottom = 0;
	for (const part of chosen) {
		if (part.layer === 2)
			bottom += 1;
		else
			top += 1;
	}
	const otherSide = matched.filter(part => !sideIncluded(part, query)).length;
	const hiddenSkipped = matched.filter(part => sideIncluded(part, query) && part.hidden && !query.includeHidden).length;
	const kindLabel = query.by === 'value' ? '同值' : '同封装';
	const scopeLabel = query.scope === 'board'
		? '全板'
		: query.side === 'both'
			? '当前面（双面）'
			: query.side === 'bottom'
				? '当前面（底层）'
				: '当前面（顶层）';
	const hiddenLabel = query.includeHidden ? '包含隐藏器件' : '不含隐藏器件';
	const lines = [
		`${kindLabel} · ${scopeLabel} · ${hiddenLabel} · 列表筛选不参与`,
		`${chosen.length} 颗（顶 ${top} / 底 ${bottom}）`,
	];
	if (otherSide)
		lines.push(`另有 ${otherSide} 颗在其他面，这次不改`);
	if (hiddenSkipped)
		lines.push(`另有 ${hiddenSkipped} 颗已隐藏，这次不改`);
	return {
		ids: chosen.map(part => part.id),
		top,
		bottom,
		otherSide,
		hiddenSkipped,
		summary: lines.join('。'),
	};
}

export function batchRejection(parts: readonly BatchPart[], query: BatchQuery, described: BatchDescription): string | null {
	const matched = parts.filter(part => identityKey(part, query.by) === query.key);
	if (!matched.length)
		return query.by === 'value' ? '没有这个同值目标' : '没有这个同封装目标';
	if (query.by === 'value' && matched.some(part => !part.batchable))
		return '缺值器件不能按值批量修改';
	if (query.by === 'footprint' && matched.some(part => !part.footprintBatchable))
		return '这个封装没有稳定编号，不能只按名称合并后批量修改';
	if (!described.ids.length)
		return `这个范围里没有器件：${described.summary}`;
	return null;
}

function identityKey(part: BatchPart, by: BatchBy): string {
	return by === 'value' ? part.groupKey : part.footprintKey;
}

function sideIncluded(part: BatchPart, query: BatchQuery): boolean {
	if (query.scope === 'board' || query.side === 'both')
		return true;
	if (query.side === 'bottom')
		return part.layer === 2;
	return part.layer !== 2;
}

function included(part: BatchPart, query: BatchQuery): boolean {
	if (!sideIncluded(part, query))
		return false;
	if (!query.includeHidden && part.hidden)
		return false;
	return true;
}
