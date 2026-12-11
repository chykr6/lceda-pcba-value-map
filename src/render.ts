import type { BBox, BoardModel, ComponentModel, PartOverride, PartView, Pt, QuarterTurn, RenderOptions, SheetPage, SheetView, Side } from './model';
import type { ViewPose } from './view-transform';
import { footprintIdentity } from './batch';
import { compareDesignator, hiddenByPrefixes } from './filter';
import { buildValueGroups, componentIdentity, effectiveDnp, isManual, placementProgress } from './group';
import { buildLabel } from './label';
import { offsetToScreen } from './label-adjust';
import { poseBBox, poseComponent, posePoint } from './view-transform';

const PAGE_W = 1480;
const MARGIN = 40;
const MAX_DRAW_H = 1680;

interface Placed {
	comp: ComponentModel;
	text: string;
	missing: boolean;
	showCross: boolean;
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
	offsetX: number;
	offsetY: number;
	labelRotation: 0 | 90;
}

interface Panel {
	title: string;
	side: 'top' | 'bottom';
	paths: Pt[][];
	comps: ComponentModel[];
	pose: ViewPose;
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
		mirrorBottom: true,
		rotation: 0,
		hiddenPrefixes: [],
		pngScale: 2,
		showTitle: false,
		titleVersion: '',
		titleDate: '',
	};
}

/** 第一块面板在 SVG 里的纵向偏移。点击区域测试要和它一致。 */
export const FIRST_PANEL_OFFSET = 34;

export function fileStem(name: string): string {
	const stem = name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'PCB';
	return `${stem}_贴片元件值`;
}

export function renderSheet(
	board: BoardModel,
	options: RenderOptions,
	overrides: Record<string, PartOverride>,
	placedIds: ReadonlySet<string> = new Set(),
	today = '',
): SheetView {
	const top = board.components.filter(comp => comp.layer !== 2).length;
	const bottom = board.components.length - top;
	const parts = board.components.map(comp => describePart(comp, options, overrides, placedIds));
	parts.sort((a, b) => compareDesignator(a.designator, b.designator));
	const groups = buildValueGroups(parts);
	const progress = placementProgress(parts);
	const drawn = parts.filter(part => part.onSheet);
	const shown = drawn.length;
	const dnpCount = drawn.filter(part => part.dnp).length;
	const missing = drawn.filter(part => part.missing).length;
	const partById = new Map(parts.map(part => [part.id, part]));
	const panels = panelsFor(board, options);
	const chunks: string[] = [];
	let cursor = FIRST_PANEL_OFFSET;

	const pages: SheetPage[] = [];
	const resolvedTitleDate = options.showTitle ? (options.titleDate || today) : '';
	if (panels.length === 0) {
		const svg = emptySvg(board.name, '这块板没有可绘制的元件或板框');
		const side = options.side === 'bottom' ? 'bottom' : 'top';
		return {
			svg,
			width: PAGE_W,
			height: 160,
			parts,
			summary: { shown, dnp: dnpCount, missing, top, bottom },
			filename: fileStem(board.name),
			groups,
			progress,
			pages: [{
				side,
				sideLabel: side === 'bottom' ? '底层' : '顶层',
				svg,
				width: PAGE_W,
				height: 160,
			}],
			resolvedTitleDate,
		};
	}

	const builtPanels = panels.map(panel => ({ panel, built: layoutPanel(panel, options, partById) }));
	const width = Math.max(...builtPanels.map(({ built }) => built.width));
	const header = documentHeader(board.name, options, resolvedTitleDate, width);
	cursor = header.height;
	for (const { panel, built } of builtPanels) {
		pages.push({
			side: panel.side,
			sideLabel: panel.side === 'bottom' ? '底层' : '顶层',
			svg: standaloneSvg(built.body, built.width, built.height),
			width: built.width,
			height: built.height,
		});
		chunks.push(shiftSvg(built.body, cursor));
		cursor += built.height;
	}

	const height = cursor + 28;
	const cross = options.markDnp ? '不贴装的器件已打叉。' : '当前未绘制不贴装打叉。';
	const footer = `红字是元件值或型号，不是位号。${cross}本页 ${shown} 个，不贴装 ${dnpCount} 个，缺值 ${missing} 个。`;
	const svg = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${num(height)}" viewBox="0 0 ${width} ${num(height)}" preserveAspectRatio="xMidYMid meet">`,
		`<rect width="100%" height="100%" fill="#ffffff"/>`,
		header.svg,
		chunks.join(''),
		`<text x="${MARGIN}" y="${num(height - 10)}" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="11" fill="#666">${esc(footer)}</text>`,
		`</svg>`,
	].join('');

	return {
		svg,
		width,
		height,
		parts,
		summary: { shown, dnp: dnpCount, missing, top, bottom },
		filename: fileStem(board.name),
		groups,
		progress,
		pages,
		resolvedTitleDate,
	};
}

function describePart(
	comp: ComponentModel,
	options: RenderOptions,
	overrides: Record<string, PartOverride>,
	placedIds: ReadonlySet<string>,
): PartView {
	const override = overrides[comp.id];
	const built = buildLabel(comp, options.mode, options.appendRating, options.showNote);
	const identity = componentIdentity(comp);
	const footprint = footprintIdentity(comp);
	const hidden = hiddenByPrefixes(comp.designator, options.hiddenPrefixes);
	const onSide = options.side === 'both' || (options.side === 'bottom' ? comp.layer === 2 : comp.layer !== 2);
	return {
		id: comp.id,
		designator: comp.designator,
		text: override && typeof override.text === 'string' ? override.text : built.text,
		dnp: effectiveDnp(comp.dnp, override),
		layer: comp.layer,
		missing: identity.kind === 'missing',
		groupKey: identity.key,
		groupLabel: identity.label,
		batchable: identity.batchable,
		manual: isManual(override),
		hidden,
		onSheet: onSide && !hidden,
		placed: placedIds.has(comp.id),
		footprintKey: footprint.key,
		footprintLabel: footprint.label,
		footprintBatchable: footprint.batchable,
		labelRotation: override?.labelRotation === 90 ? 90 : 0,
		offsetX: override?.offsetX ?? 0,
		offsetY: override?.offsetY ?? 0,
		fontSize: typeof override?.fontSize === 'number' ? override.fontSize : null,
	};
}

function panelsFor(board: BoardModel, options: RenderOptions): Panel[] {
	const sides: Array<'top' | 'bottom'> = options.side === 'both' ? ['top', 'bottom'] : [options.side];
	return sides.map((one) => {
		const comps = board.components.filter((comp) => {
			const onSide = one === 'bottom' ? comp.layer === 2 : comp.layer !== 2;
			return onSide && !hiddenByPrefixes(comp.designator, options.hiddenPrefixes);
		});
		const pose: ViewPose = {
			mirrorX: one === 'bottom' && options.mirrorBottom,
			rotation: options.rotation,
		};
		const box = contentBounds(board.paths, comps);
		return {
			title: panelTitle(one, pose.mirrorX, options.rotation),
			side: one,
			pose,
			paths: box ? board.paths.map(path => path.map(point => posePoint(point, box, pose))) : board.paths,
			comps: box ? comps.map(comp => poseComponent(comp, box, pose)) : comps,
		};
	});
}

function panelTitle(side: 'top' | 'bottom', mirror: boolean, rotation: QuarterTurn): string {
	const base = side === 'top'
		? '顶层'
		: mirror ? '底层（从背面看，已左右翻转）' : '底层（未镜像）';
	return rotation === 0 ? base : `${base} · 旋转 ${rotation}°`;
}

export function contentBounds(paths: Pt[][], comps: Array<{ bbox: BBox }>): BBox | null {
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

function layoutPanel(panel: Panel, options: RenderOptions, partById: Map<string, PartView>): { body: string; width: number; height: number } {
	const box = contentBounds(panel.paths, panel.comps);
	if (!box) {
		return {
			body: `<text x="${MARGIN}" y="36" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="13" fill="#666">${esc(panel.title)}：这一面没有元件</text>`,
			width: PAGE_W,
			height: 56,
		};
	}
	const frame = screenFrame(box);
	const milH = Math.max(1, box.maxY - box.minY + 40);
	const drawH = milH * frame.scale;
	const project = (x: number, y: number) => projectBoardPoint(x, y, box);

	const placed = panel.comps.map(comp => placeOne(comp, requirePart(partById, comp.id), options, project));
	separateLabels(placed);
	applyManualOffsets(placed, panel.pose, frame.scale);
	const fitted = fitPanelContent(placed, drawH);
	for (const item of placed) {
		item.x += fitted.dx;
		item.y += fitted.dy;
		item.cx += fitted.dx;
		item.cy += fitted.dy;
	}

	const paths = panel.paths.map(path => drawPath(path, (x, y) => {
		const point = project(x, y);
		return { x: point.x + fitted.dx, y: point.y + fitted.dy };
	})).join('');
	const partsSvg = [...placed].sort((a, b) => (b.w * b.h) - (a.w * a.h)).map(drawPart).join('');
	const body = [
		`<text x="${MARGIN}" y="16" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="13" font-weight="700" fill="#5b2fd6">${esc(panel.title)}</text>`,
		`<g>`,
		paths,
		partsSvg,
		`</g>`,
	].join('');
	return { body, width: fitted.width, height: fitted.height };
}

/** 在保持板坐标比例的前提下，把最终文字、旋转和描边都放进页面。 */
function fitPanelContent(items: Placed[], drawH: number): { dx: number; dy: number; width: number; height: number } {
	let minX = MARGIN;
	let minY = 26;
	let maxX = PAGE_W - MARGIN;
	let maxY = 26 + drawH;
	for (const item of items) {
		// 字体由宿主提供，按一字一 em 留出边界，涵盖 W 等宽字形。
		const textW = Math.max(item.lw, ...item.lines.map(line => Array.from(line).length * item.fs));
		const textH = item.lh;
		const halo = Math.max(2, item.fs * 0.22) + 2;
		const hw = (item.labelRotation === 90 ? textH : textW) / 2 + halo;
		const hh = (item.labelRotation === 90 ? textW : textH) / 2 + halo;
		minX = Math.min(minX, item.x - 1, item.cx - hw);
		minY = Math.min(minY, item.y - 1, item.cy - hh);
		maxX = Math.max(maxX, item.x + item.w + 1, item.cx + hw);
		maxY = Math.max(maxY, item.y + item.h + 1, item.cy + hh);
		if (item.showRef && item.h >= 26)
			maxX = Math.max(maxX, item.x + 2 + Array.from(item.comp.designator).length * 8);
	}
	const dx = MARGIN - minX;
	const dy = 26 - minY;
	return {
		dx,
		dy,
		width: Math.max(PAGE_W, Math.ceil(maxX + dx + MARGIN)),
		height: maxY + dy + 18,
	};
}

export function projectBoardPoint(x: number, y: number, box: BBox): Pt {
	const frame = screenFrame(box);
	return { x: frame.originX + x * frame.scale, y: frame.originY - y * frame.scale };
}

function screenFrame(box: BBox): { scale: number; originX: number; originY: number } {
	const milW = Math.max(1, box.maxX - box.minX + 40);
	const milH = Math.max(1, box.maxY - box.minY + 40);
	const minX = box.minX - 20;
	const maxY = box.maxY + 20;
	let scale = (PAGE_W - MARGIN * 2) / milW;
	if (milH * scale > MAX_DRAW_H)
		scale = MAX_DRAW_H / milH;
	const drawW = milW * scale;
	return {
		scale,
		originX: (PAGE_W - drawW) / 2 - minX * scale,
		originY: 26 + maxY * scale,
	};
}

function requirePart(partById: Map<string, PartView>, id: string): PartView {
	const part = partById.get(id);
	if (!part)
		throw new Error(`图纸缺少元件 ${id} 的视图数据`);
	return part;
}

function placeOne(
	comp: ComponentModel,
	part: PartView,
	options: RenderOptions,
	project: (x: number, y: number) => Pt,
): Placed {
	const p1 = project(comp.bbox.minX, comp.bbox.maxY);
	const p2 = project(comp.bbox.maxX, comp.bbox.minY);
	const x = Math.min(p1.x, p2.x);
	const y = Math.min(p1.y, p2.y);
	const w = Math.max(1, Math.abs(p2.x - p1.x));
	const h = Math.max(1, Math.abs(p2.y - p1.y));
	const laid = layoutText(part.text, w, h, clamp(options.minFont, 8, 18), part.fontSize);
	return {
		comp,
		text: part.text,
		missing: part.missing,
		showCross: options.markDnp && part.dnp,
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
		offsetX: part.offsetX,
		offsetY: part.offsetY,
		labelRotation: part.labelRotation,
	};
}

function layoutText(text: string, boxW: number, boxH: number, minFont: number, fixedFont: number | null): { lines: string[]; fs: number; lw: number; lh: number } {
	const plain = text.trim() || ' ';
	if (fixedFont != null) {
		const lines = wrapLines(plain, fixedFont, Math.max(boxW * 0.94, fixedFont * 3.2));
		return {
			lines,
			fs: fixedFont,
			lw: Math.max(...lines.map(line => textWidth(line, fixedFont)), 1),
			lh: lines.length * fixedFont * 1.16,
		};
	}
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
	const spin = item.labelRotation === 90
		? ` transform="rotate(90 ${num(item.cx)} ${num(item.cy)})"`
		: '';
	const shifted = Math.hypot(item.cx - (item.x + item.w / 2), item.cy - (item.y + item.h / 2)) > 8;
	const leader = shifted
		? `<line x1="${num(item.x + item.w / 2)}" y1="${num(item.y + item.h / 2)}" x2="${num(item.cx)}" y2="${num(item.cy)}" stroke="#b9b9b9" stroke-width="0.8"/>`
		: '';
	const ref = item.showRef && item.comp.designator && item.h >= 26
		? `<text x="${num(item.x + 2)}" y="${num(item.y + 9)}" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="8" fill="#8a8a8a">${esc(item.comp.designator)}</text>`
		: '';
	const cross = item.showCross
		? `<line x1="${num(item.x)}" y1="${num(item.y)}" x2="${num(item.x + item.w)}" y2="${num(item.y + item.h)}" stroke="#161616" stroke-width="2"/><line x1="${num(item.x + item.w)}" y1="${num(item.y)}" x2="${num(item.x)}" y2="${num(item.y + item.h)}" stroke="#161616" stroke-width="2"/>`
		: '';
	return [
		`<g data-id="${esc(item.comp.id)}" style="cursor:pointer">`,
		`<rect x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}" fill="#ffffff" stroke="#222" stroke-width="1"/>`,
		leader,
		ref,
		`<text x="${num(item.cx)}" y="${num(item.cy)}"${spin} text-anchor="middle" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="${item.fs}" font-weight="700" fill="#d40000" stroke="#ffffff" stroke-width="${num(halo)}" paint-order="stroke fill" stroke-linejoin="round">${tspans}</text>`,
		cross,
		`</g>`,
	].join('');
}

function shiftSvg(body: string, dy: number): string {
	return `<g transform="translate(0 ${num(dy)})">${body}</g>`;
}

function emptySvg(name: string, message: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_W}" height="160" viewBox="0 0 ${PAGE_W} 160" preserveAspectRatio="xMidYMid meet"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="40" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="16" font-weight="700">${esc(name)}</text><text x="40" y="72" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="14" fill="#666">${esc(message)}</text></svg>`;
}

function documentHeader(boardName: string, options: RenderOptions, date: string, width: number): { svg: string; height: number } {
	if (!options.showTitle) {
		return {
			svg: `<text x="${MARGIN}" y="22" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="15" font-weight="700" fill="#222">${esc(boardName)}  贴片元件值图</text>`,
			height: FIRST_PANEL_OFFSET,
		};
	}
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
		throw new Error('标题栏缺少有效日期');
	const rows: Array<[string, string]> = [
		['板名', boardName],
		['版本', options.titleVersion],
		['面别', sheetSideLabel(options.side)],
		['日期', date],
	];
	const lines = rows.map((row, index) => {
		const y = 24 + index * 16;
		return `<text x="${MARGIN + 8}" y="${y}" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="12" fill="#222"><tspan font-weight="700">${esc(row[0])}</tspan> ${esc(row[1])}</text>`;
	}).join('');
	const height = 24 + rows.length * 16 + 10;
	return {
		svg: `<rect x="${MARGIN}" y="8" width="${width - MARGIN * 2}" height="${height - 14}" fill="#ffffff" stroke="#222" stroke-width="1"/>${lines}`,
		height,
	};
}

function sheetSideLabel(side: Side): string {
	if (side === 'both')
		return '双面';
	if (side === 'bottom')
		return '底层';
	return '顶层';
}

function standaloneSvg(body: string, width: number, height: number): string {
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${num(height)}" viewBox="0 0 ${width} ${num(height)}" preserveAspectRatio="xMidYMid meet">`,
		`<rect width="100%" height="100%" fill="#ffffff"/>`,
		body,
		`</svg>`,
	].join('');
}

function applyManualOffsets(items: Placed[], pose: ViewPose, scale: number): void {
	for (const item of items) {
		if (!item.offsetX && !item.offsetY)
			continue;
		const delta = offsetToScreen({ x: item.offsetX, y: item.offsetY }, pose, scale);
		item.cx += delta.x;
		item.cy += delta.y;
	}
}

/** 人工偏移在当前面板比例下的屏幕位移。测试用它核对图纸，不读取预览缩放。 */
export function manualLabelShift(paths: Pt[][], comps: Array<{ bbox: BBox }>, pose: ViewPose, offset: Pt): Pt {
	const source = contentBounds(paths, comps);
	if (!source)
		throw new Error('没有可绘制内容，不能换算标签偏移');
	const posedPaths = paths.map(path => path.map(point => posePoint(point, source, pose)));
	const posedComps = comps.map(comp => ({ bbox: poseBBox(comp.bbox, source, pose) }));
	const posed = contentBounds(posedPaths, posedComps);
	if (!posed)
		throw new Error('变换后没有可绘制内容，不能换算标签偏移');
	return offsetToScreen(offset, pose, screenFrame(posed).scale);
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
