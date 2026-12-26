import type { LabelTurn, Pt } from './model';

export interface Frame {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface LabelLayout {
	lines: { text: string; width: number }[];
	fs: number;
	rotation: LabelTurn;
	/** 旋转后的实际占用范围。 */
	width: number;
	height: number;
	external: boolean;
}

export const LINE_HEIGHT = 1.16;

// 主线程没有 DOM。按 Arial Bold 的常用字宽排版，SVG 的 textLength 使用同一宽度。
export function textWidth(text: string, size: number): number {
	let em = 0;
	for (const ch of text) {
		if (' ilI.,:;|!\'/'.includes(ch))
			em += 0.28;
		else if ('-frt()'.includes(ch))
			em += 0.36;
		else if (ch === 'W')
			em += 1;
		else if ('MmwΩ%'.includes(ch))
			em += 0.87;
		else if (/[A-Z]/.test(ch))
			em += 0.69;
		else if (ch.charCodeAt(0) > 255)
			em += 1;
		else
			em += 0.57;
	}
	return em * size;
}

function fitLines(lines: string[], box: Frame, rotation: LabelTurn, minFont: number, fixed: number | null): LabelLayout {
	const along = rotation === 90 ? box.h : box.w;
	const across = rotation === 90 ? box.w : box.h;
	const em = lines.map(line => textWidth(line, 1));
	const rows = 1 + (lines.length - 1) * LINE_HEIGHT;
	const available = along - 3;
	const size = Math.min(16, available / Math.max(...em), (across - 2) / rows);
	const fs = fixed ?? Math.max(minFont, Math.floor(size * 2) / 2);
	// 最小字号下允许轻度收窄，绝不把数值和单位拆行。
	const widths = em.map(units => fixed === null ? Math.max(units * fs * 0.73, Math.min(available, units * fs)) : units * fs);
	const width = Math.max(...widths);
	const height = rows * fs;
	return {
		lines: lines.map((text, i) => ({ text, width: widths[i] })),
		fs,
		rotation,
		width: rotation === 90 ? height : width,
		height: rotation === 90 ? width : height,
		external: false,
	};
}

function overflow(label: LabelLayout, box: Frame): number {
	return Math.max(0, label.width + 1 - box.w) + Math.max(0, label.height + 1 - box.h);
}

function bestDirection(lines: string[], box: Frame, rotation: LabelTurn | null, minFont: number, fixed: number | null): LabelLayout {
	if (rotation !== null)
		return fitLines(lines, box, rotation, minFont, fixed);
	const flat = fitLines(lines, box, 0, minFont, fixed);
	if (box.h <= box.w || (overflow(flat, box) === 0 && box.h < box.w * 1.5))
		return flat;
	const upright = fitLines(lines, box, 90, minFont, fixed);
	return overflow(upright, box) <= overflow(flat, box) ? upright : flat;
}

/** 优先单行，允许按空格分行。放不下时在框外保留完整文字。 */
export function layoutLabel(
	text: string,
	box: Frame,
	rotation: LabelTurn | null,
	minFont: number,
	fixed: number | null,
): LabelLayout {
	const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
	if (!lines.length)
		return { lines: [], fs: 0, rotation: 0, width: 0, height: 0, external: false };
	const original = bestDirection(lines, box, rotation, minFont, fixed);
	if (fixed !== null || overflow(original, box) === 0)
		return original;

	if (lines.length === 1 && lines[0].includes(' ')) {
		const words = lines[0].split(/\s+/);
		for (let i = 1; i < words.length; i++) {
			const split = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
			const wrapped = bestDirection(split, box, rotation, minFont, fixed);
			if (overflow(wrapped, box) === 0)
				return wrapped;
		}
	}

	if (overflow(original, box) <= 1)
		return original;
	const outside = fitLines(lines, box, rotation ?? 0, minFont, Math.max(minFont, 13));
	return { ...outside, external: true };
}

export function labelFrame(label: LabelLayout, center: Pt): Frame {
	return {
		x: center.x - label.width / 2,
		y: center.y - label.height / 2,
		w: label.width,
		h: label.height,
	};
}

function overlap(a: Frame, b: Frame): boolean {
	return a.x < b.x + b.w + 1 && a.x + a.w + 1 > b.x && a.y < b.y + b.h + 1 && a.y + a.h + 1 > b.y;
}

/** 引线两端落在元件框和文字块的边沿，防止横线穿字。 */
export function leaderEndpoints(box: Frame, label: Frame): { start: Pt; end: Pt } {
	const home = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
	const end = {
		x: Math.max(label.x, Math.min(label.x + label.w, home.x)),
		y: Math.max(label.y, Math.min(label.y + label.h, home.y)),
	};
	const start = {
		x: Math.max(box.x, Math.min(box.x + box.w, end.x)),
		y: Math.max(box.y, Math.min(box.y + box.h, end.y)),
	};
	return { start, end };
}

// 线段与矩形在 X、Y 和线段法线上的投影均重合才相交。
function crosses(start: Pt, end: Pt, rect: Frame): boolean {
	const dx = end.x - start.x;
	const dy = end.y - start.y;
	const x = rect.x + rect.w / 2 - (start.x + end.x) / 2;
	const y = rect.y + rect.h / 2 - (start.y + end.y) / 2;
	return Math.abs(x) * 2 < rect.w + Math.abs(dx) + 1
		&& Math.abs(y) * 2 < rect.h + Math.abs(dy) + 1
		&& Math.abs(x * dy - y * dx) * 2 < (rect.w + 1) * Math.abs(dy) + (rect.h + 1) * Math.abs(dx);
}

/** 优先留在框内。框外从四边及斜向寻找空位，先避开沿途的元件和文字，再选最短引线。 */
export function labelCenter(label: LabelLayout, box: Frame, obstacles: Frame[], labels: Frame[]): Pt {
	const home = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
	const initial = labelFrame(label, home);
	if (!label.external && !labels.some(other => overlap(initial, other))
		&& (overflow(label, box) === 0 || !obstacles.some(other => other !== box && overlap(initial, other)))) {
		return home;
	}

	const occupied = [...obstacles, ...labels];
	const candidates: { center: Pt; score: number }[] = [];
	for (const axis of ['x', 'y'] as const) {
		const across = axis === 'x' ? 'y' : 'x';
		const size = axis === 'x' ? 'w' : 'h';
		const side = axis === 'x' ? 'h' : 'w';
		const half = initial[size] / 2;
		const diagonal = (box[side] + initial[side]) / 2 + 5;
		for (const sign of [-1, 1]) {
			const ordered = occupied.slice().sort((a, b) => sign * (a[axis] - b[axis]));
			for (const shift of [0, diagonal, -diagonal, diagonal + 12, -diagonal - 12, diagonal + 32, -diagonal - 32]) {
				const center = { ...home };
				center[axis] += sign * (box[size] / 2 + half + 9);
				center[across] += shift;
				for (const other of ordered) {
					if (overlap(labelFrame(label, center), other))
						center[axis] = sign < 0 ? other[axis] - half - 4 : other[axis] + other[size] + half + 4;
				}
				const { start, end } = leaderEndpoints(box, labelFrame(label, center));
				let score = Math.hypot(start.x - end.x, start.y - end.y) + Math.abs(shift) * 0.2;
				for (const other of occupied) {
					if (other !== box && crosses(start, end, other))
						score += 100;
				}
				candidates.push({ center, score });
			}
		}
	}
	return candidates.sort((a, b) => a.score - b.score)[0].center;
}
