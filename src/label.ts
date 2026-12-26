import type { LabelMode } from './model';
import { refPrefix } from './filter';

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

export type ElectricalKind = 'R' | 'C' | 'L';
type ValueHint = ElectricalKind | 'auto';
type ElectricalSource = Pick<LabelSource, 'designator' | 'name' | 'other'>;

const PARAMETER_KEYS = {
	R: ['阻值', '电阻值', 'Resistance'],
	C: ['容值', '电容值', 'Capacitance'],
	L: ['感值', '电感量', 'Inductance'],
};

export const VALUE_FIELD_KEYS = ['Value', '值', 'VAL'] as const;
export const RATING_FIELD_KEYS = [
	'耐压',
	'额定电压',
	'电压',
	'Voltage Rating',
	'Voltage-Supply(Max)',
	'Overload Voltage (Max)',
	'Voltage',
	'额定功率',
	'功率',
	'Power(Watts)',
	'Power',
	'额定电流',
	'电流',
	'Current Rating',
	'Current',
	'规格',
	'Rating',
	'Description',
	'描述',
] as const;

function fieldValues(other: Record<string, string>, keys: readonly string[]): string[] {
	const fields = new Map(Object.entries(other).map(([key, value]) => [key.toLowerCase(), value.trim()]));
	const matches: string[] = [];
	for (const key of keys) {
		const value = fields.get(key.toLowerCase());
		if (value)
			matches.push(value);
	}
	return matches;
}

export function pick(other: Record<string, string>, keys: readonly string[]): string {
	return fieldValues(other, keys)[0] ?? '';
}

const RATING = /(\d+\/\d+|\d+(?:\.\d+)?)\s*([munµk]?)([VWA])(?![a-z\d])/gi;

/** 同一种额定参数按来源优先级取一次，容差不参与分组。 */
export function collectRatings(chunks: string[]): string[] {
	const found = new Map<string, string>();
	for (const chunk of chunks) {
		for (const [, amount, prefix, unit] of chunk.matchAll(RATING)) {
			const key = unit.toUpperCase();
			if (!found.has(key))
				found.set(key, stripZeros(amount) + prefix.replace(/[µμ]/g, 'u') + key);
		}
	}
	return ['V', 'W', 'A'].filter(key => found.has(key)).map(key => found.get(key)!);
}

function hintOf(source: ElectricalSource): ValueHint {
	const prefix = refPrefix(source.designator);
	if (prefix === 'R' || prefix === 'RN' || prefix === 'VR' || prefix === 'RT')
		return 'R';
	if (prefix === 'C' || prefix === 'CN')
		return 'C';
	if (prefix === 'L' || prefix === 'FB')
		return 'L';
	const name = source.name.toLowerCase();
	if (name.includes('电阻') || name.includes('resistor'))
		return 'R';
	if (name.includes('电容') || name.includes('capacitor'))
		return 'C';
	if (name.includes('电感') || name.includes('inductor') || name.includes('磁珠') || name.includes('ferrite'))
		return 'L';
	return 'auto';
}

/**
 * 只在移除容差和额定参数后整段匹配。不能把型号 GD32F305RBT6 中的 32F
 * 或裸数字当成元件值。SI 数值用于分组，图纸保留原单位以便与 BOM 核对。
 */
function parseElectrical(raw: string, hint: ValueHint) {
	const token = raw
		.replace(/[μµ]/g, 'u')
		.replace(/欧姆?|ohms?/gi, 'Ω')
		.replace(/(?:±|\+\/-)?\s*\d+(?:\.\d+)?\s*%/g, ' ')
		.replace(RATING, ' ')
		.replace(/^[\s,，;/]+|[\s,，;/]+$/g, '')
		.replace(/\s+/g, '');

	// 4K7、3u3 等中置小数点写法。无阻容感上下文时，2n7002 这类型号不能按容值解释。
	const infix = hint === 'auto' ? /^(\d+)([mMkKrR])(\d+)(Ω?)$/ : /^(\d+)([pnuUmMkKrR])(\d+)([ΩFfHh]?)$/;
	const decimal = token.replace(infix, '$1.$3$2$4').replace(/[NPU](?=[FfHh]$)/, mark => mark.toLowerCase());
	const match = /^(\d+(?:\.\d+)?)([pnuUmMkKrR]?)([ΩFfHh]?)$/.exec(decimal);
	if (!match)
		return null;
	const [, amount, mark, suffix] = match;
	const unit = suffix.toUpperCase();
	if (!unit && !mark)
		return null;
	const kind = unit === 'Ω' ? 'R' : unit === 'F' ? 'C' : unit === 'H' ? 'L' : implicitKind(mark, hint);
	if (!kind)
		return null;
	const factor = scaleOf(mark, kind);
	if (factor == null)
		return null;
	const si = Number(amount) * factor;
	if (!Number.isFinite(si))
		return null;
	const text = kind === 'R'
		? formatOhm(amount, mark)
		: stripZeros(amount) + mark.replace('U', 'u') + (kind === 'C' ? 'F' : 'H');
	return { kind, si, text };
}

function implicitKind(mark: string, hint: ValueHint): ElectricalKind | null {
	if (mark === 'R' || mark === 'r')
		return 'R';
	if (mark === 'k' || mark === 'K' || mark === 'M')
		return hint === 'C' || hint === 'L' ? null : 'R';
	if (mark === 'm') {
		if (hint === 'L')
			return 'L';
		if (hint === 'C')
			return 'C';
		return 'R';
	}
	if (hint === 'L')
		return 'L';
	if (hint === 'R')
		return 'R';
	return 'C';
}

function scaleOf(mark: string, kind: ElectricalKind): number | null {
	if (!mark)
		return 1;
	if (mark === 'p' || mark === 'P')
		return 1e-12;
	if (mark === 'n' || mark === 'N')
		return 1e-9;
	if (mark === 'u' || mark === 'U')
		return 1e-6;
	if (mark === 'm')
		return 1e-3;
	if (mark === 'k' || mark === 'K')
		return 1e3;
	if (mark === 'M')
		return 1e6;
	if (mark === 'R' || mark === 'r')
		return kind === 'R' ? 1 : null;
	return null;
}

/** 图纸标签和同值批量操作共用取值规则。是否显示额定参数不影响分组。 */
export function electricalValue(source: ElectricalSource, value: string) {
	const hint = hintOf(source);
	const parameter = hint === 'auto' ? '' : pick(source.other, PARAMETER_KEYS[hint]);
	const parsed = parseElectrical(value, hint) ?? parseElectrical(parameter, hint) ?? parseElectrical(source.name, hint);
	if (!parsed)
		return null;
	const ratings = collectRatings([value, parameter, source.name, ...fieldValues(source.other, RATING_FIELD_KEYS)]);
	return { ...parsed, hint, ratings };
}

export function compactElectrical(raw: string): string {
	return parseElectrical(raw, 'auto')?.text ?? raw.trim();
}

export function isElectrical(value: string): boolean {
	return parseElectrical(value, 'auto') !== null;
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

function specific(candidates: string[]): string {
	for (const candidate of candidates) {
		const text = candidate.trim();
		if (!text || isGeneric(text) || isLcsc(text))
			continue;
		return text;
	}
	return '';
}

const DNP_VALUE = /^(?:dnp|dni|nc|n\/a|nc\/dnp|不贴|不贴装|空贴|不焊)$/i;

function productionText(source: LabelSource, value: string, appendRating: boolean): string {
	const electrical = electricalValue(source, value);
	if (electrical) {
		const rating = electrical.ratings[0];
		return appendRating && rating ? `${electrical.text} ${rating}` : electrical.text;
	}
	const prefix = refPrefix(source.designator);
	if (prefix === 'TP')
		return source.designator;
	const marking = pick(source.other, ['Marking']);
	if (hintOf(source) === 'auto' && marking && !DNP_VALUE.test(marking) && !/^(?:-+|=\{.+\})$/.test(marking))
		return marking;
	if ((prefix === 'X' || prefix === 'Y') && /^\d+(?:\.\d+)?\s*[kmg]?hz$/i.test(value))
		return value;
	return specific([source.mpn, source.name, value, source.footprint]);
}

export function buildLabel(source: LabelSource, mode: LabelMode, appendRating: boolean, showNote: boolean): { text: string; missing: boolean } {
	const value = pick(source.other, VALUE_FIELD_KEYS);
	let primary = '';

	if (mode === 'production') {
		primary = productionText(source, value, appendRating);
	}
	else if (mode === 'value') {
		primary = collectRatings([value]).length ? value : compactElectrical(value) || specific([source.name, source.mpn, source.footprint]);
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

const DNP_KEY = /^(?:dnp|dni|do not (?:populate|install|fit)|不贴装?)$/i;
const FITTED_KEY = /^(?:fitted|populated?|installed|install|(?:是否)?(?:贴装|安装|装配))$/i;
const DNP_TRUE = /^(?:1|true|yes|[y是])$/i;
const FITTED_FALSE = /^(?:0|false|no|[n否不])$/i;

export function detectDnp(addIntoBom: boolean, name: string, other: Record<string, string>): boolean {
	if (!addIntoBom || DNP_VALUE.test(name.trim()))
		return true;
	for (const [field, value] of Object.entries(other)) {
		const key = field.trim();
		const text = value.trim();
		if (DNP_KEY.test(key) && DNP_TRUE.test(text))
			return true;
		if (FITTED_KEY.test(key) && FITTED_FALSE.test(text))
			return true;
		// N/A 和 NC 常出现在无关的规格、引脚等属性里，仅在装配/值字段中代表不贴。
		if (DNP_VALUE.test(text) && (!/^(?:nc|n\/a)$/i.test(text) || FITTED_KEY.test(key) || /^(?:value|值|val|marking)$/i.test(key)))
			return true;
	}
	return false;
}
