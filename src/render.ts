import type { Frame, LabelLayout } from './label-layout';
import type { BBox, BoardModel, ComponentModel, PartOverride, PartView, Pt, QuarterTurn, RenderOptions, SheetPage, SheetView } from './model';
import type { ViewPose } from './view-transform';
import { footprintIdentity } from './batch';
import { compareDesignator, hiddenByPrefixes } from './filter';
import { buildValueGroups, componentIdentity, effectiveDnp, isManual, placementProgress } from './group';
import { buildLabel } from './label';
import { offsetToScreen } from './label-adjust';
import { labelCenter, labelFrame, layoutLabel, leaderEndpoints, LINE_HEIGHT, textWidth } from './label-layout';
import { A4_MARGIN_MM, A4_PAGE_MM, A4_SHEET_MM, PRINT_TITLE_BAND_MM } from './print';
import { poseBBox, poseComponent, posePoint } from './view-transform';

// SVG 内部每毫米 8 个单位，输出物理尺寸按 A4 固定。打印由 @page 提供同样的页边距。
const UNITS_PER_MM = 8;
const PAGE_W = A4_PAGE_MM.width * UNITS_PER_MM;
const PAGE_H = A4_PAGE_MM.height * UNITS_PER_MM;
const FRAME_W = A4_SHEET_MM.width * UNITS_PER_MM;
const FRAME_H = A4_SHEET_MM.height * UNITS_PER_MM;
const TITLE_H = PRINT_TITLE_BAND_MM * UNITS_PER_MM;
const MARGIN = A4_MARGIN_MM * UNITS_PER_MM;

const BLACK = { fill: '#fff', stroke: '#222', text: '#000' };
const COLOR = {
	R: { fill: '#fff4ed', stroke: '#bd6143', text: '#a43116' },
	C: { fill: '#edf6ff', stroke: '#5491cc', text: '#0a509d' },
	L: { fill: '#f5f0ff', stroke: '#9071cb', text: '#6339a7' },
	part: { fill: '#f6f8fb', stroke: '#8190a3', text: '#213550' },
	missing: { fill: '#fff8db', stroke: '#be8d29', text: '#885409' },
	dnp: { fill: '#f5f5f5', stroke: '#98a2af', text: '#516071' },
};

interface Placed extends Frame {
	part: PartView;
	label: LabelLayout;
	center: Pt;
	showCross: boolean;
	showRef: boolean;
}

interface Panel {
	title: string;
	side: 'top' | 'bottom';
	bounds: BBox | null;
	paths: Pt[][];
	comps: ComponentModel[];
	pose: ViewPose;
}

export function defaultOptions(): RenderOptions {
	return {
		side: 'top',
		mode: 'production',
		color: false,
		markDnp: true,
		showDesignator: false,
		appendRating: false,
		showNote: false,
		minFont: 11,
		mirrorBottom: true,
		rotation: 0,
		hiddenPrefixes: ['TP'],
		pngScale: 2,
		showTitle: false,
		titleVersion: '',
		titleDate: '',
	};
}

/** 第一块面板在 SVG 里的纵向偏移。点击区域测试要和它一致。 */
export const FIRST_PANEL_OFFSET = MARGIN;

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
	const pages: SheetPage[] = [];
	const resolvedTitleDate = options.showTitle ? (options.titleDate || today) : '';
	const width = PAGE_W;
	const height = PAGE_H * panels.length;
	const titleHeight = options.showTitle ? TITLE_H : 0;
	const drawingHeight = FRAME_H - titleHeight;
	for (const [index, panel] of panels.entries()) {
		const built = layoutPanel(panel, options, partById, drawingHeight);
		const sideLabel = panel.side === 'bottom' ? '底层' : '顶层';
		pages.push({
			side: panel.side,
			sideLabel,
			svg: standaloneSvg(built.print, built.width, built.height, A4_SHEET_MM.width, drawingHeight / UNITS_PER_MM),
			width: built.width,
			height: built.height,
		});
		const header = options.showTitle ? documentHeader(board.name, options, panel.title, resolvedTitleDate) : '';
		const scale = FRAME_W / built.width;
		chunks.push(`<g transform="translate(0 ${FIRST_PANEL_OFFSET + index * PAGE_H})"><g transform="translate(${MARGIN} 0)">${header}<g transform="translate(0 ${titleHeight}) scale(${scale})">${built.body}</g></g></g>`);
	}
	const svg = standaloneSvg(`<g data-drawing="">${chunks.join('')}</g>`, width, height, A4_PAGE_MM.width, A4_PAGE_MM.height * panels.length);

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
		kind: identity.kind,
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
		labelRotation: override?.labelRotation ?? null,
		offsetX: override?.offsetX ?? 0,
		offsetY: override?.offsetY ?? 0,
		fontSize: typeof override?.fontSize === 'number' ? override.fontSize : null,
	};
}

function panelsFor(board: BoardModel, options: RenderOptions): Panel[] {
	const sides: Array<'top' | 'bottom'> = options.side === 'both' ? ['top', 'bottom'] : [options.side];
	// 正反面共用整板边界，隐藏 TP 或切换面别时不改变板框比例和中心。
	const box = contentBounds(board.paths, board.components);
	return sides.map((one) => {
		const comps = board.components.filter((comp) => {
			const onSide = one === 'bottom' ? comp.layer === 2 : comp.layer !== 2;
			return onSide && !hiddenByPrefixes(comp.designator, options.hiddenPrefixes);
		});
		const pose: ViewPose = {
			mirrorX: one === 'bottom' && options.mirrorBottom,
			rotation: options.rotation,
		};
		return {
			bounds: box && poseBBox(box, box, pose),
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

function layoutPanel(panel: Panel, options: RenderOptions, partById: Map<string, PartView>, height: number) {
	// 面别和观察方向保留为 SVG 元数据，纸面默认只画板框和元件。
	const description = `<desc>${esc(panel.title)}</desc>`;
	const box = panel.bounds;
	if (!box)
		return { body: description, print: description, width: FRAME_W, height };

	const frame = screenFrame(box, height);
	const project = (x: number, y: number) => ({ x: frame.originX + x * frame.scale, y: frame.originY - y * frame.scale });
	const placed = panel.comps.map((comp) => {
		const part = requirePart(partById, comp.id);
		const topLeft = project(comp.bbox.minX, comp.bbox.maxY);
		const bottomRight = project(comp.bbox.maxX, comp.bbox.minY);
		const rect = {
			...topLeft,
			w: Math.max(1, bottomRight.x - topLeft.x),
			h: Math.max(1, bottomRight.y - topLeft.y),
		};
		const showCross = options.markDnp && part.dnp;
		const label = layoutLabel(showCross ? '' : part.text, rect, part.labelRotation, options.minFont, part.fontSize);
		const showRef = options.showDesignator && !showCross && label.lines.length > 0 && part.text !== part.designator
			&& rect.h >= label.height + 22 && rect.w >= textWidth(part.designator, 8) + 6;
		return { ...rect, part, label, showCross, showRef, center: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } };
	});
	positionLabels(placed, panel.pose, frame.scale);
	const fitted = fitPanelContent(placed, height);
	for (const item of placed) {
		item.x += fitted.dx;
		item.y += fitted.dy;
		item.center.x += fitted.dx;
		item.center.y += fitted.dy;
	}

	const paths = panel.paths.map(path => drawPath(path, (x, y) => {
		const point = project(x, y);
		return { x: point.x + fitted.dx, y: point.y + fitted.dy };
	})).join('');
	placed.sort((a, b) => (b.w * b.h) - (a.w * a.h));
	const draw = (color: boolean) => description + paths + placed.map(item => drawPart(item, color)).join('');
	const print = draw(false);
	return { body: options.color ? draw(true) : print, print, width: fitted.width, height: fitted.height };
}

function positionLabels(items: Placed[], pose: ViewPose, scale: number): void {
	const taken: Frame[] = [];
	// 优先固定能放进封装的标注，再安排需要引线的标注。
	const fits = (item: Placed) => item.label.width <= item.w && item.label.height <= item.h;
	const order = [...items].sort((a, b) => Number(fits(b)) - Number(fits(a)) || compareDesignator(a.part.designator, b.part.designator));
	for (const item of order) {
		if (!item.label.lines.length)
			continue;
		const { offsetX, offsetY } = item.part;
		const center = labelCenter(item.label, item, items, taken);
		const delta = offsetToScreen({ x: offsetX, y: offsetY }, pose, scale);
		item.center = { x: center.x + delta.x, y: center.y + delta.y };
		taken.push(labelFrame(item.label, item.center));
	}
}

/** 越过可打印区时只扩大内部坐标范围，纸张和边距保持不变。 */
function fitPanelContent(items: Placed[], height: number): { dx: number; dy: number; width: number; height: number } {
	let minX = 0;
	let minY = 0;
	let maxX = FRAME_W;
	let maxY = height;
	for (const item of items) {
		const label = labelFrame(item.label, item.center);
		const pad = item.label.fs;
		minX = Math.min(minX, item.x - 1, label.x - pad);
		minY = Math.min(minY, item.y - 1, label.y - pad);
		maxX = Math.max(maxX, item.x + item.w + 1, label.x + label.w + pad);
		maxY = Math.max(maxY, item.y + item.h + 1, label.y + label.h + pad);
	}
	const ratio = Math.max((maxX - minX) / FRAME_W, (maxY - minY) / height);
	const width = Math.ceil(FRAME_W * ratio);
	const fittedHeight = height * width / FRAME_W;
	return {
		dx: (width - minX - maxX) / 2,
		dy: (fittedHeight - minY - maxY) / 2,
		width,
		height: fittedHeight,
	};
}

export function projectBoardPoint(x: number, y: number, box: BBox): Pt {
	const frame = screenFrame(box);
	return { x: frame.originX + x * frame.scale, y: frame.originY - y * frame.scale };
}

function screenFrame(box: BBox, height = FRAME_H): { scale: number; originX: number; originY: number } {
	const scale = Math.min(FRAME_W / (box.maxX - box.minX + 40), height / (box.maxY - box.minY + 40));
	return {
		scale,
		originX: (FRAME_W - (box.minX + box.maxX) * scale) / 2,
		originY: (height + (box.minY + box.maxY) * scale) / 2,
	};
}

function requirePart(partById: Map<string, PartView>, id: string): PartView {
	const part = partById.get(id);
	if (!part)
		throw new Error(`图纸缺少元件 ${id} 的视图数据`);
	return part;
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
	return `<path d="${cmds.join(' ')}" fill="none" stroke="#111" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>`;
}

function drawPart(item: Placed, color: boolean): string {
	const { part, label, center, showCross } = item;
	const ink = color ? COLOR[showCross ? 'dnp' : part.kind] : BLACK;
	const cx = num(center.x);
	const cy = num(center.y);
	const lineHeight = label.fs * LINE_HEIGHT;
	const first = label.fs * 0.35 - (label.lines.length - 1) * lineHeight / 2;
	const spans = label.lines.map((line, index) =>
		`<tspan x="${cx}" dy="${num(index === 0 ? first : lineHeight)}" textLength="${num(line.width)}" lengthAdjust="spacingAndGlyphs">${esc(line.text)}</tspan>`,
	).join('');
	const spin = label.rotation === 90 ? ` transform="rotate(90 ${cx} ${cy})"` : '';
	const x = item.x + item.w / 2;
	const y = item.y + item.h / 2;
	const shifted = Math.hypot(center.x - x, center.y - y) > 1;
	const { start, end } = leaderEndpoints(item, labelFrame(label, center));
	const leader = shifted && (start.x !== end.x || start.y !== end.y)
		? `<line x1="${num(start.x)}" y1="${num(start.y)}" x2="${num(end.x)}" y2="${num(end.y)}" stroke="#222" stroke-width="0.9"/>`
		: '';
	const showKey = label.external && part.kind === 'part' && item.w > textWidth(part.designator, 11) + 2 && item.h >= 13;
	const ref = showKey
		? `<text x="${num(x)}" y="${num(y + 3.85)}" text-anchor="middle" font-size="11" fill="#222">${esc(part.designator)}</text>`
		: item.showRef
			? `<text x="${num(item.x + 3)}" y="${num(item.y + 10)}" font-size="8" fill="#333">${esc(part.designator)}</text>`
			: '';
	const cross = showCross
		? `<path d="M${num(item.x)} ${num(item.y)} l${num(item.w)} ${num(item.h)} M${num(item.x + item.w)} ${num(item.y)} l-${num(item.w)} ${num(item.h)}" stroke="#161616" stroke-width="1.6" fill="none"/>`
		: '';
	const halo = shifted ? ' stroke="#fff" stroke-width="2.5" paint-order="stroke fill" stroke-linejoin="round"' : '';
	return [
		`<g data-id="${esc(part.id)}" style="cursor:pointer">`,
		`<title>${esc([part.designator, part.text, part.dnp ? '不贴装' : ''].filter(Boolean).join(' · '))}</title>`,
		`<rect x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}" fill="${ink.fill}" stroke="${ink.stroke}" stroke-width="0.9"/>`,
		leader,
		spans ? `<text x="${cx}" y="${cy}"${spin} text-anchor="middle" font-size="${label.fs}" font-weight="700" fill="${ink.text}"${halo}>${spans}</text>` : '',
		ref,
		cross,
		'</g>',
	].join('');
}

function documentHeader(boardName: string, options: RenderOptions, side: string, date: string): string {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
		throw new Error('标题栏缺少有效日期');
	const rows = [
		['板名', boardName],
		['版本', options.titleVersion],
		['面别', options.side === 'both' ? `双面 · ${side}` : side],
		['日期', date],
	];
	return rows.map(([field, value], index) =>
		`<text x="0" y="${32 + index * 42}" font-size="30" fill="#111"><tspan font-weight="700">${field}</tspan> ${esc(value)}</text>`,
	).join('');
}

function standaloneSvg(body: string, width: number, height: number, widthMm: number, heightMm: number): string {
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" font-family="Arial, Microsoft YaHei, sans-serif" width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${width} ${num(height)}" preserveAspectRatio="xMidYMid meet">`,
		`<rect width="100%" height="100%" fill="#ffffff"/>`,
		body,
		`</svg>`,
	].join('');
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
