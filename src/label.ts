import type { LabelMode } from './model';

export interface LabelSource {
	designator: string;
	name: string;
	mpn: string;
	supplierId: string;
	footprint: string;
	other: Record<string, string>;
}

const GENERIC = /^(?:res|r|cap|c|led|diode|[dl]|conn|connector|sw|switch|button|inductor|bead|fb|fuse|[fyuq]|xtal|crystal|ic|mosfet|transistor|电阻|电容|电感|二极管|三极管|连接器|按键|晶振|保险丝|磁珠|排针|排母|led灯|发光二极管)$/i;

export function isGeneric(value: string): boolean {
	return GENERIC.test(value.trim());
}

export function isLcsc(value: string): boolean {
	return /^C\d{3,}$/i.test(value.trim());
}

function stripZeros(value: string): string {
	if (!value.includes('.'))
		return value;
	let text = value;
	while (text.endsWith('0') && text.includes('.'))
		text = text.slice(0, -1);
	if (text.endsWith('.'))
		text = text.slice(0, -1);
	return text;
}

/** 把库里的阻容感写法收成装配图上常用的短写法：10kΩ → 10K，0Ω → 0R。 */
export function compactElectrical(raw: string): string {
	let text = raw.trim().replace(/±\s*\d+(?:\.\d+)?\s*%/g, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
	text = text.replace(/μ/g, 'u').replace(/µ/g, 'u');

	const ohm = text.match(/^(\d+(?:\.\d+)?)\s*(?:([pnumk])\s*)?(?:Ω|ohm|欧)$/i);
	if (ohm)
		return formatOhm(ohm[1], ohm[2] || '');

	const euro = text.match(/^(\d+)([kmr])(\d+)$/i);
	if (euro)
		return formatOhm(`${euro[1]}.${euro[3]}`, euro[2]);

	const short = text.match(/^(\d+(?:\.\d+)?)([kmr])$/i);
	if (short)
		return formatOhm(short[1], short[2]);

	text = text.replace(/(\d+(?:\.\d+)?)([pnum])?F/gi, (_, n: string, unit = '') => `${stripZeros(n)}${unit.toLowerCase()}F`);
	text = text.replace(/(\d+(?:\.\d+)?)([pnum])?H/gi, (_, n: string, unit = '') => `${stripZeros(n)}${unit.toLowerCase()}H`);
	return text.trim();
}

function formatOhm(numberText: string, unit: string): string {
	const n = stripZeros(numberText);
	const mark = unit.toLowerCase();
	if (mark === 'k')
		return `${n}K`;
	if (unit === 'M')
		return `${n}M`;
	if (mark === 'm')
		return `${n}mΩ`;
	if (!mark) {
		if (n === '0')
			return '0R';
		return `${n}Ω`;
	}
	if (mark === 'r')
		return n === '0' ? '0R' : `${n}Ω`;
	return `${n}${mark}Ω`;
}

export function isElectrical(value: string): boolean {
	const text = value.replace(/±\s*\d+(?:\.\d+)?\s*%/g, '').replace(/[\s,]/g, '');
	if (!/\d/.test(text))
		return false;
	// 整段就是阻容感。单位必填，避免把 GD32F305RBT6 里的 “32F”，或单独的数字，认成阻容。
	return /^\d+(?:\.\d+)?(?:[pnumkKM]|[kKmMrR]\d+)(?:Ω|ohm|欧)?$/.test(text)
		|| /^\d+(?:\.\d+)?(?:[Ω欧rR]|ohm)$/.test(text)
		|| /^\d+(?:\.\d+)?[pnuµμm]?[FfHh](?:\d+(?:\.\d+)?V)?$/.test(text);
}

export const VALUE_FIELD_KEYS = ['Value', '值', 'value', 'VAL'] as const;
export const RATING_FIELD_KEYS = ['耐压', '电压', 'Voltage', '规格', 'Rating', 'Description', '描述'] as const;

export function pick(other: Record<string, string>, keys: readonly string[]): string {
	const map = new Map<string, string>();
	for (const [key, value] of Object.entries(other))
		map.set(key.toLowerCase(), value.trim());
	for (const key of keys) {
		const value = map.get(key.toLowerCase());
		if (value)
			return value;
	}
	return '';
}

function findRating(chunks: string[]): string {
	return collectRatings(chunks)[0] ?? '';
}

/** 识别电压、功率、电流。容差不算额定参数，避免 ±1% 把同值电阻拆开。 */
export function collectRatings(chunks: string[]): string[] {
	const blob = chunks.filter(Boolean).join(' ');
	const out: string[] = [];
	const voltage = blob.match(/(\d+(?:\.\d+)?)\s*V(?![a-z])/i);
	if (voltage?.[1])
		out.push(`${stripZeros(voltage[1])}V`);
	const watt = blob.match(/(\d+(?:\.\d+)?|\d+\/\d+)\s*W(?![a-z])/i);
	if (watt?.[1])
		out.push(watt[1].includes('/') ? `${watt[1]}W` : `${stripZeros(watt[1])}W`);
	const amp = blob.match(/(\d+(?:\.\d+)?)\s*A(?![a-z])/i);
	if (amp?.[1])
		out.push(`${stripZeros(amp[1])}A`);
	return out;
}

function specific(candidates: string[]): string {
	for (const candidate of candidates) {
		const text = candidate.trim();
		if (!text || isGeneric(text) || isLcsc(text))
			continue;
		return text;
	}
	return '';
}

function electricalText(value: string): string {
	if (!value || !isElectrical(value))
		return '';
	return compactElectrical(value);
}

export function buildLabel(source: LabelSource, mode: LabelMode, appendRating: boolean, showNote: boolean): { text: string; missing: boolean } {
	const value = pick(source.other, VALUE_FIELD_KEYS);
	let primary = '';

	if (mode === 'production') {
		const electrical = electricalText(value) || electricalText(source.name);
		if (electrical) {
			primary = electrical;
			if (appendRating) {
				const rating = findRating([
					value,
					source.name,
					pick(source.other, RATING_FIELD_KEYS),
				]);
				if (rating && !primary.includes(rating))
					primary = `${primary} ${rating}`;
			}
		}
		else {
			primary = specific([source.mpn, source.name, value, source.footprint]);
		}
	}
	else if (mode === 'value') {
		primary = electricalText(value) || value || specific([source.name, source.mpn, source.footprint]);
	}
	else if (mode === 'name') {
		primary = source.name || specific([value, source.mpn, source.footprint]);
	}
	else if (mode === 'mpn') {
		primary = source.mpn || specific([source.name, value, source.footprint]);
	}
	else if (mode === 'supplier') {
		primary = source.supplierId || specific([source.mpn, source.name, value]);
	}
	else {
		primary = source.footprint || specific([source.name, value, source.mpn]);
	}

	const missing = !primary;
	if (!primary)
		primary = source.designator || '?';

	if (showNote && mode === 'production') {
		const note = pick(source.other, ['备注', 'Description', '描述', 'Comment', 'Note']);
		const clean = note.replace(/\s+/g, ' ').trim();
		if (clean.length >= 2 && clean.length <= 18 && clean !== primary && !primary.includes(clean) && !clean.includes(primary))
			primary = `${primary}\n${clean}`;
	}

	return { text: primary, missing };
}

const DNP_VALUE = /^(?:dnp|dni|nc|n\/a|不贴|不贴装|空贴|不焊)$/i;
const DNP_KEY = /dnp|dni|fitted|populate|install|贴装|安装|装配/i;
const DNP_FALSE = new Set(['0', 'false', 'no', 'n', '否', '不', '不贴', '不贴装', '空贴', 'dnp', 'dni', 'nc', 'n/a']);

export function detectDnp(addIntoBom: boolean, name: string, other: Record<string, string>): boolean {
	if (!addIntoBom)
		return true;
	if (DNP_VALUE.test(name.trim()))
		return true;
	for (const [key, value] of Object.entries(other)) {
		const text = value.trim();
		if (DNP_VALUE.test(text))
			return true;
		if (DNP_KEY.test(key) && DNP_FALSE.has(text.toLowerCase()))
			return true;
	}
	return false;
}
