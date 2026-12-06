import type { BBox, BoardModel, ComponentModel, PartOverride, PartView, Pt, RenderOptions, SheetView, Side } from './model';
import { buildLabel } from './label';

const PAGE_W = 1480;
const MARGIN = 40;
const MAX_DRAW_H = 1680;

interface Placed {
	comp: ComponentModel;
	text: string;
	missing: boolean;
	dnp: boolean;
	x: number;
	y: number;
	w: number;
	h: number;
	lines: string[];
	fs: number;
	cx: number;
	cy: number;
	lw: number;
	lh: number;
	showRef: boolean;
}

interface Panel {
	title: string;
	paths: Pt[][];
	comps: ComponentModel[];
}

export function defaultOptions(): RenderOptions {
	return {
		side: 'top',
		mode: 'production',
		markDnp: true,
		showDesignator: false,
		appendRating: true,
		showNote: true,
		minFont: 11,
	};
}

export function fileStem(name: string): string {
	const stem = name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'PCB';
	return `${stem}_贴片元件值`;
}

export function renderSheet(board: BoardModel, options: RenderOptions, overrides: Record<string, PartOverride>): SheetView {
	const top = board.components.filter(comp => comp.layer !== 2).length;
	const bottom = board.components.length - top;
	const panels = panelsFor(board, options.side);
	const chunks: string[] = [];
	const parts: PartView[] = [];
	let cursor = 34;
	let shown = 0;
	let dnpCount = 0;
	let missing = 0;

	if (panels.length === 0) {
		const svg = emptySvg(board.name, '这块板没有可绘制的元件或板框');
		return {
			svg,
			width: PAGE_W,
			height: 160,
			parts,
			summary: { shown: 0, dnp: 0, missing: 0, top, bottom },
			filename: fileStem(board.name),
		};
	}

	for (const panel of panels) {
		const built = layoutPanel(panel, options, overrides);
		chunks.push(shiftSvg(built.body, cursor));
		cursor += built.height;
		for (const part of built.parts) {
			parts.push(part);
			shown++;
			if (part.dnp)
				dnpCount++;
			if (part.missing)
				missing++;
		}
	}

	const height = cursor + 28;
	const title = `${esc(board.name)}  贴片元件值图`;
	const footer = `红字是元件值或型号，不是位号。打叉 = 不贴装。共 ${shown} 个，打叉 ${dnpCount} 个，缺值 ${missing} 个。`;
	const svg = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_W}" height="${height}" viewBox="0 0 ${PAGE_W} ${height}">`,
		`<rect width="100%" height="100%" fill="#ffffff"/>`,
		`<text x="${MARGIN}" y="22" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="15" font-weight="700" fill="#222">${title}</text>`,
		chunks.join(''),
		`<text x="${MARGIN}" y="${height - 10}" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="11" fill="#666">${esc(footer)}</text>`,
		`</svg>`,
	].join('');

	parts.sort(compareDesignator);
	return {
		svg,
		width: PAGE_W,
		height,
		parts,
		summary: { shown, dnp: dnpCount, missing, top, bottom },
		filename: fileStem(board.name),
	};
}

function panelsFor(board: BoardModel, side: Side): Panel[] {
	const sides: Array<'top' | 'bottom'> = side === 'both' ? ['top', 'bottom'] : [side];
	return sides.map((one) => {
		const comps = board.components.filter(comp => one === 'bottom' ? comp.layer === 2 : comp.layer !== 2);
		const mirror = one === 'bottom';
		return {
			title: one === 'bottom' ? '底层（从背面看，已左右翻转）' : '顶层',
			paths: mirror ? mirrorPaths(board.paths, comps) : board.paths,
			comps: mirror ? mirrorComps(comps, board.paths) : comps,
		};
	});
}

function mirrorPaths(paths: Pt[][], comps: ComponentModel[]): Pt[][] {
	const flip = flipXOf(paths, comps);
	return paths.map(path => path.map(p => ({ x: flip(p.x), y: p.y })));
}

function mirrorComps(comps: ComponentModel[], paths: Pt[][]): ComponentModel[] {
	const flip = flipXOf(paths, comps);
	return comps.map(comp => ({
		...comp,
		x: flip(comp.x),
		bbox: {
			minX: flip(comp.bbox.maxX),
			maxX: flip(comp.bbox.minX),
			minY: comp.bbox.minY,
			maxY: comp.bbox.maxY,
		},
	}));
}

function flipXOf(paths: Pt[][], comps: ComponentModel[]): (x: number) => number {
	const box = contentBox(paths, comps);
	if (!box)
		return x => x;
	const sum = box.minX + box.maxX;
	return x => sum - x;
}

function contentBox(paths: Pt[][], comps: ComponentModel[]): BBox | null {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	const take = (x: number, y: number) => {
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	};
	for (const path of paths) {
		for (const p of path)
			take(p.x, p.y);
	}
	for (const comp of comps) {
		take(comp.bbox.minX, comp.bbox.minY);
		take(comp.bbox.maxX, comp.bbox.maxY);
	}
	if (!Number.isFinite(minX))
		return null;
	return { minX, minY, maxX, maxY };
}

function layoutPanel(panel: Panel, options: RenderOptions, overrides: Record<string, PartOverride>): { body: string; height: number; parts: PartView[] } {
	const box = contentBox(panel.paths, panel.comps);
	if (!box) {
		return {
			body: `<text x="${MARGIN}" y="36" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="13" fill="#666">${esc(panel.title)}：这一面没有元件</text>`,
			height: 56,
			parts: [],
		};
	}
	const milW = Math.max(1, box.maxX - box.minX + 40);
	const milH = Math.max(1, box.maxY - box.minY + 40);
	const minX = box.minX - 20;
	const maxY = box.maxY + 20;
	let scale = (PAGE_W - MARGIN * 2) / milW;
	if (milH * scale > MAX_DRAW_H)
		scale = MAX_DRAW_H / milH;
	const drawW = milW * scale;
	const drawH = milH * scale;
	const originX = (PAGE_W - drawW) / 2 - minX * scale;
	const originY = 26 + maxY * scale;
	const project = (x: number, y: number) => ({ x: originX + x * scale, y: originY - y * scale });

	const placed = panel.comps.map(comp => placeOne(comp, options, overrides, project));
	separateLabels(placed);

	const paths = panel.paths.map(path => drawPath(path, project)).join('');
	const partsSvg = [...placed].sort((a, b) => (b.w * b.h) - (a.w * a.h)).map(drawPart).join('');
	const body = [
		`<text x="${MARGIN}" y="16" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="13" font-weight="700" fill="#5b2fd6">${esc(panel.title)}</text>`,
		`<g>`,
		paths,
		partsSvg,
		`</g>`,
	].join('');
	const parts = placed.map(item => ({
		id: item.comp.id,
		designator: item.comp.designator,
		text: item.text,
		dnp: item.dnp,
		layer: item.comp.layer,
		missing: item.missing,
	}));
	return { body, height: 26 + drawH + 18, parts };
}

function placeOne(
	comp: ComponentModel,
	options: RenderOptions,
	overrides: Record<string, PartOverride>,
	project: (x: number, y: number) => Pt,
): Placed {
	const ov = overrides[comp.id];
	const built = buildLabel(comp, options.mode, options.appendRating, options.showNote);
	const text = ov && typeof ov.text === 'string' ? ov.text : built.text;
	const missing = ov && typeof ov.text === 'string' ? !ov.text.trim() : built.missing;
	const dnp = options.markDnp && (typeof ov?.dnp === 'boolean' ? ov.dnp : comp.dnp);
	const p1 = project(comp.bbox.minX, comp.bbox.maxY);
	const p2 = project(comp.bbox.maxX, comp.bbox.minY);
	const x = Math.min(p1.x, p2.x);
	const y = Math.min(p1.y, p2.y);
	const w = Math.max(1, Math.abs(p2.x - p1.x));
	const h = Math.max(1, Math.abs(p2.y - p1.y));
	const laid = layoutText(text, w, h, clamp(options.minFont, 8, 18));
	return {
		comp,
		text,
		missing,
		dnp,
		x,
		y,
		w,
		h,
		lines: laid.lines,
		fs: laid.fs,
		cx: x + w / 2,
		cy: y + h / 2,
		lw: laid.lw,
		lh: laid.lh,
		showRef: options.showDesignator,
	};
}

function layoutText(text: string, boxW: number, boxH: number, minFont: number): { lines: string[]; fs: number; lw: number; lh: number } {
	const plain = text.trim() || ' ';
	const start = Math.min(26, Math.max(minFont, Math.min(boxH * 0.46, 22)));
	for (let fs = start; fs >= minFont - 0.01; fs -= 0.5) {
		const size = Math.max(minFont, Math.round(fs * 2) / 2);
		const lines = wrapLines(plain, size, Math.max(boxW * 0.94, 8));
		const lw = Math.max(...lines.map(line => textWidth(line, size)), 1);
		const lh = lines.length * size * 1.16;
		if ((lw <= boxW * 0.98 && lh <= boxH * 0.92) || size <= minFont) {
			if (lw <= boxW * 0.98 && lh <= boxH * 0.92)
				return { lines, fs: size, lw, lh };
			const wide = wrapLines(plain, minFont, Math.max(boxW, minFont * 3.2));
			return {
				lines: wide,
				fs: minFont,
				lw: Math.max(...wide.map(line => textWidth(line, minFont)), 1),
				lh: wide.length * minFont * 1.16,
			};
		}
	}
	return { lines: [plain], fs: minFont, lw: textWidth(plain, minFont), lh: minFont * 1.16 };
}

function wrapLines(text: string, fs: number, maxW: number): string[] {
	const paragraphs = text.split(/\n/).map(line => line.trim()).filter(Boolean);
	const source = paragraphs.length ? paragraphs : [' '];
	const out: string[] = [];
	for (const para of source) {
		if (textWidth(para, fs) <= maxW) {
			out.push(para);
			continue;
		}
		if (para.includes(' ')) {
			let line = '';
			for (const word of para.split(' ')) {
				const next = line ? `${line} ${word}` : word;
				if (textWidth(next, fs) <= maxW) {
					line = next;
				}
				else {
					if (line)
						out.push(line);
					line = word;
				}
			}
			if (line)
				out.push(line);
			continue;
		}
		let line = '';
		for (const ch of para) {
			if (line && textWidth(line + ch, fs) > maxW) {
				out.push(line);
				line = ch;
			}
			else {
				line += ch;
			}
		}
		if (line)
			out.push(line);
	}
	return out.slice(0, 4);
}

function textWidth(text: string, fs: number): number {
	let width = 0;
	for (const ch of text)
		width += ch.charCodeAt(0) > 255 ? fs : fs * 0.56;
	return width;
}

function separateLabels(items: Placed[]): void {
	const homes = items.map(item => ({ x: item.cx, y: item.cy }));
	const movable = items.map(item => !fitsInside(item));
	for (let iter = 0; iter < 24; iter++) {
		let moved = false;
		for (let i = 0; i < items.length; i++) {
			for (let j = i + 1; j < items.length; j++) {
				if (!movable[i] && !movable[j])
					continue;
				const a = labelBox(items[i]);
				const b = labelBox(items[j]);
				const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
				const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
				if (ox <= 0 || oy <= 0)
					continue;
				const areaI = items[i].w * items[i].h;
				const areaJ = items[j].w * items[j].h;
				const moveI = movable[i] ? (movable[j] ? areaJ / (areaI + areaJ + 1) : 1) : 0;
				const moveJ = movable[j] ? (movable[i] ? areaI / (areaI + areaJ + 1) : 1) : 0;
				if (ox < oy) {
					const dir = items[i].cx <= items[j].cx ? -1 : 1;
					items[i].cx += dir * (ox / 2 + 1.5) * moveI;
					items[j].cx -= dir * (ox / 2 + 1.5) * moveJ;
				}
				else {
					const dir = items[i].cy <= items[j].cy ? -1 : 1;
					items[i].cy += dir * (oy / 2 + 1.5) * moveI;
					items[j].cy -= dir * (oy / 2 + 1.5) * moveJ;
				}
				moved = true;
			}
		}
		for (let i = 0; i < items.length; i++) {
			if (!movable[i])
				continue;
			const maxShift = Math.max(36, Math.max(items[i].w, items[i].h));
			const dx = items[i].cx - homes[i].x;
			const dy = items[i].cy - homes[i].y;
			const dist = Math.hypot(dx, dy);
			if (dist > maxShift) {
				items[i].cx = homes[i].x + dx / dist * maxShift;
				items[i].cy = homes[i].y + dy / dist * maxShift;
			}
		}
		if (!moved)
			break;
	}
}

function fitsInside(item: Placed): boolean {
	const box = labelBox(item);
	return box.x >= item.x - 1 && box.y >= item.y - 1 && box.x + box.w <= item.x + item.w + 1 && box.y + box.h <= item.y + item.h + 1;
}

function labelBox(item: Placed): { x: number; y: number; w: number; h: number } {
	return { x: item.cx - item.lw / 2 - 1, y: item.cy - item.lh / 2 - 1, w: item.lw + 2, h: item.lh + 2 };
}

function drawPath(points: Pt[], project: (x: number, y: number) => Pt): string {
	if (points.length < 2)
		return '';
	const cmds = points.map((p, index) => {
		const s = project(p.x, p.y);
		return `${index === 0 ? 'M' : 'L'}${num(s.x)} ${num(s.y)}`;
	});
	const first = points[0];
	const last = points[points.length - 1];
	if (points.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < 5)
		cmds.push('Z');
	return `<path d="${cmds.join(' ')}" fill="none" stroke="#7a3cff" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>`;
}

function drawPart(item: Placed): string {
	const halo = Math.max(2, item.fs * 0.22);
	const firstDy = item.lines.length === 1
		? item.fs * 0.35
		: -(item.lines.length - 1) * item.fs * 1.16 / 2 + item.fs * 0.35;
	const tspans = item.lines.map((line, index) => {
		const dy = index === 0 ? firstDy : item.fs * 1.16;
		return `<tspan x="${num(item.cx)}" dy="${num(dy)}">${esc(line)}</tspan>`;
	}).join('');
	const shifted = Math.hypot(item.cx - (item.x + item.w / 2), item.cy - (item.y + item.h / 2)) > 8;
	const leader = shifted
		? `<line x1="${num(item.x + item.w / 2)}" y1="${num(item.y + item.h / 2)}" x2="${num(item.cx)}" y2="${num(item.cy)}" stroke="#b9b9b9" stroke-width="0.8"/>`
		: '';
	const ref = item.showRef && item.comp.designator && item.h >= 26
		? `<text x="${num(item.x + 2)}" y="${num(item.y + 9)}" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="8" fill="#8a8a8a">${esc(item.comp.designator)}</text>`
		: '';
	const cross = item.dnp
		? `<line x1="${num(item.x)}" y1="${num(item.y)}" x2="${num(item.x + item.w)}" y2="${num(item.y + item.h)}" stroke="#161616" stroke-width="2"/><line x1="${num(item.x + item.w)}" y1="${num(item.y)}" x2="${num(item.x)}" y2="${num(item.y + item.h)}" stroke="#161616" stroke-width="2"/>`
		: '';
	return [
		`<g data-id="${esc(item.comp.id)}" style="cursor:pointer">`,
		`<rect x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}" fill="#ffffff" stroke="#222" stroke-width="1"/>`,
		leader,
		ref,
		`<text x="${num(item.cx)}" y="${num(item.cy)}" text-anchor="middle" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="${item.fs}" font-weight="700" fill="#d40000" stroke="#ffffff" stroke-width="${num(halo)}" paint-order="stroke fill" stroke-linejoin="round">${tspans}</text>`,
		cross,
		`</g>`,
	].join('');
}

function shiftSvg(body: string, dy: number): string {
	return `<g transform="translate(0 ${num(dy)})">${body}</g>`;
}

function emptySvg(name: string, message: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_W}" height="160" viewBox="0 0 ${PAGE_W} 160"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="40" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="16" font-weight="700">${esc(name)}</text><text x="40" y="72" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="14" fill="#666">${esc(message)}</text></svg>`;
}

function compareDesignator(a: PartView, b: PartView): number {
	const left = rank(a.designator);
	const right = rank(b.designator);
	if (left.prefix !== right.prefix)
		return left.prefix.localeCompare(right.prefix);
	if (left.number !== right.number)
		return left.number - right.number;
	return left.rest.localeCompare(right.rest);
}

function rank(value: string): { prefix: string; number: number; rest: string } {
	let index = 0;
	while (index < value.length && /[A-Z]/i.test(value[index]))
		index++;
	const prefix = value.slice(0, index);
	const start = index;
	while (index < value.length && /\d/.test(value[index]))
		index++;
	const digits = value.slice(start, index);
	return {
		prefix,
		number: digits ? Number(digits) : 0,
		rest: value.slice(index),
	};
}

function clamp(value: number, min: number, max: number): number {
	if (!Number.isFinite(value))
		return min;
	return Math.min(max, Math.max(min, value));
}

function num(value: number): string {
	return (Math.round(value * 100) / 100).toString();
}

function esc(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}
