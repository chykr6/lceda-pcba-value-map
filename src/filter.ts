/**
 * 位号隐藏会进入图纸和导出。
 * 列表筛选只决定侧栏显示哪些行，不参与渲染、贴片进度或导出。
 */

export interface ListFilter {
	query: string;
	missingOnly: boolean;
	dnpOnly: boolean;
	manualOnly: boolean;
}

export interface ListFilterPart {
	designator: string;
	text: string;
	groupLabel: string;
	missing: boolean;
	dnp: boolean;
	manual: boolean;
}

/** 位号字母前缀：TP12 → TP，H1 → H，HDR1 → HDR。H 不会误伤 HDR。 */
export function refPrefix(designator: string): string {
	const match = /^([a-z]+)/i.exec(designator.trim());
	return match ? match[1].toUpperCase() : '';
}

export function hiddenByPrefixes(designator: string, prefixes: readonly string[]): boolean {
	const prefix = refPrefix(designator);
	if (!prefix)
		return false;
	for (const item of prefixes) {
		if (item.trim().toUpperCase() === prefix)
			return true;
	}
	return false;
}

export function compareDesignator(a: string, b: string): number {
	const left = rankDesignator(a);
	const right = rankDesignator(b);
	if (left.prefix !== right.prefix)
		return left.prefix.localeCompare(right.prefix);
	if (left.number !== right.number)
		return left.number - right.number;
	return left.rest.localeCompare(right.rest);
}

export function partMatchesListFilter(part: ListFilterPart, filter: ListFilter): boolean {
	const query = filter.query.trim().toLowerCase();
	if (query) {
		const hay = `${part.designator} ${part.text} ${part.groupLabel}`.toLowerCase();
		if (!hay.includes(query))
			return false;
	}
	if (filter.missingOnly && !part.missing)
		return false;
	if (filter.dnpOnly && !part.dnp)
		return false;
	if (filter.manualOnly && !part.manual)
		return false;
	return true;
}

function rankDesignator(value: string): { prefix: string; number: number; rest: string } {
	let index = 0;
	while (index < value.length && /[A-Z]/i.test(value[index] ?? ''))
		index++;
	const prefix = value.slice(0, index);
	const start = index;
	while (index < value.length && /\d/.test(value[index] ?? ''))
		index++;
	const digits = value.slice(start, index);
	return {
		prefix,
		number: digits ? Number(digits) : 0,
		rest: value.slice(index),
	};
}
