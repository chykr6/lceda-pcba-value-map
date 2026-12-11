import type { LocalPad, PadLike } from './geometry';
import type { BBox, BoardModel, ComponentModel, Pt } from './model';
import {
	ensureMin,
	expand,
	fitPathsToBox,
	fitTransform,
	mapPointBetweenBoxes,
	matchPads,
	padsBBox,
	pointsBBox,
	preferBody,
	sampleArc,
	transformBBox,
} from './geometry';
import { detectDnp } from './label';

/**
 * 读取当前 PCB。
 * 元件落点用焊盘/锚点（与 getState_X/Y 同为 mil）。
 * 板框折线先拟合进 getPrimitivesBBox，再按「官方元件团 → 焊盘元件团」线性映射过来，
 * 这样即使官方 BBox 是 10mil 单位，也能和器件对齐。
 */
export async function collectBoard(): Promise<BoardModel | null> {
	const info = await eda.dmt_Pcb.getCurrentPcbInfo();
	if (!info)
		return null;

	const components = await eda.pcb_PrimitiveComponent.getAll();
	const models = await mapPool(components, 12, component => readComponent(component));
	const paths = await readOutline(models);

	return {
		name: info.name || 'PCB',
		key: info.uuid || info.name || 'PCB',
		paths,
		components: models,
	};
}

async function readComponent(component: IPCB_PrimitiveComponent): Promise<ComponentModel> {
	const footprint = component.getState_Footprint();
	const other = stringifyRecord(component.getState_OtherProperty());
	const name = textOf(component.getState_Name());
	const id = component.getState_PrimitiveId();
	const x = component.getState_X();
	const y = component.getState_Y();

	const [pins, geometry] = await Promise.all([
		component.getAllPins().catch(() => []),
		footprint ? loadGeometry(footprint.libraryUuid, footprint.uuid) : Promise.resolve(undefined),
	]);

	const world: PadLike[] = pins.map(pin => ({
		padNumber: textOf(pin.getState_PadNumber()),
		x: pin.getState_X(),
		y: pin.getState_Y(),
		rotation: pin.getState_Rotation(),
		shape: pin.getState_Pad(),
	}));
	const padBox = padsBBox(world);
	const bodyBox = bodyFromGeometry(geometry, world);
	let chosen = preferBody(bodyBox, padBox) ?? padBox ?? anchorBox(x, y);
	if (!nearAnchor(chosen, x, y))
		chosen = padBox && nearAnchor(padBox, x, y) ? padBox : anchorBox(x, y);

	return {
		id,
		designator: textOf(component.getState_Designator()),
		name,
		mpn: textOf(component.getState_ManufacturerId()),
		supplierId: textOf(component.getState_SupplierId()),
		footprint: textOf(footprint?.name),
		footprintUuid: textOf(footprint?.uuid),
		footprintLibraryUuid: textOf(footprint?.libraryUuid),
		layer: component.getState_Layer() === EPCB_LayerId.BOTTOM ? 2 : 1,
		x,
		y,
		dnp: detectDnp(component.getState_AddIntoBom(), name, other),
		other,
		bbox: ensureMin(expand(chosen, 2)),
	};
}

function nearAnchor(box: BBox, x: number, y: number): boolean {
	const cx = (box.minX + box.maxX) / 2;
	const cy = (box.minY + box.maxY) / 2;
	const span = Math.max(box.maxX - box.minX, box.maxY - box.minY, 40);
	return Math.hypot(cx - x, cy - y) <= span + 200;
}

const geometryCache = new Map<string, Promise<ILIB_FootprintGeometry | undefined>>();

/** 重新读取 PCB 前清掉封装几何缓存，避免继续使用上一轮的焊盘外形。 */
export function clearFootprintGeometryCache(): void {
	geometryCache.clear();
}

function loadGeometry(libraryUuid: string, uuid: string): Promise<ILIB_FootprintGeometry | undefined> {
	const key = `${libraryUuid}:${uuid}`;
	let pending = geometryCache.get(key);
	if (!pending) {
		pending = eda.lib_Footprint.getGeometry(uuid, libraryUuid).catch(() => undefined);
		geometryCache.set(key, pending);
	}
	return pending;
}

function bodyFromGeometry(geometry: ILIB_FootprintGeometry | undefined, world: PadLike[]): BBox | null {
	if (!geometry)
		return null;
	const local: LocalPad[] = geometry.pads.map(pad => ({
		padNumber: pad.padNumber,
		x: pad.x,
		y: pad.y,
	}));
	const apply = fitTransform(matchPads(local, world));
	if (!apply)
		return null;
	return transformBBox(geometry.bodyBBox, apply);
}

async function readOutline(components: ComponentModel[]): Promise<Pt[][]> {
	const layer = EPCB_LayerId.BOARD_OUTLINE;
	const [polylines, lines, arcs] = await Promise.all([
		eda.pcb_PrimitivePolyline.getAll(undefined, layer).catch(() => []),
		eda.pcb_PrimitiveLine.getAll(undefined, layer).catch(() => []),
		eda.pcb_PrimitiveArc.getAll(undefined, layer).catch(() => []),
	]);

	const outlineIds = [
		...polylines.map(item => item.getState_PrimitiveId()),
		...lines.map(item => item.getState_PrimitiveId()),
		...arcs.map(item => item.getState_PrimitiveId()),
	].filter(Boolean);

	const rawPaths: Pt[][] = [];
	for (const polyline of polylines) {
		const points = await polygonPoints(polyline.getState_Polygon());
		if (points.length >= 2)
			rawPaths.push(points);
	}
	for (const line of lines) {
		rawPaths.push([
			{ x: line.getState_StartX(), y: line.getState_StartY() },
			{ x: line.getState_EndX(), y: line.getState_EndY() },
		]);
	}
	for (const arc of arcs) {
		rawPaths.push(sampleArc(
			arc.getState_StartX(),
			arc.getState_StartY(),
			arc.getState_EndX(),
			arc.getState_EndY(),
			arc.getState_ArcAngle(),
		));
	}
	const usable = rawPaths.filter(path => path.length >= 2);
	const stateCompBox = componentBox(components);
	if (!usable.length)
		return stateCompBox ? boxAsPath(expand(stateCompBox, 40)) : [];

	const officialOutline = outlineIds.length
		? normalizeBox(await eda.pcb_Primitive.getPrimitivesBBox(outlineIds).catch(() => null))
		: null;
	const officialComps = components.length
		? normalizeBox(await eda.pcb_Primitive.getPrimitivesBBox(components.map(c => c.id)).catch(() => null))
		: null;

	// 1) 有官方板框 BBox：先把折线塞进官方板框
	let inOfficial = usable;
	if (officialOutline)
		inOfficial = fitPathsToBox(usable, officialOutline);

	// 2) 再把「官方坐标系」映射到「焊盘/getState 坐标系」
	if (officialComps && stateCompBox) {
		const mapped = pickBestMapping(inOfficial, officialComps, stateCompBox, components);
		if (mapped.length)
			return mapped;
	}

	// 3) 退路：直接按元件团拟合（保持板框形状，包住元件）
	if (stateCompBox) {
		const pad = Math.max(30, Math.max(stateCompBox.maxX - stateCompBox.minX, stateCompBox.maxY - stateCompBox.minY) * 0.06);
		return fitPathsToBox(usable, expand(stateCompBox, pad));
	}
	return inOfficial;
}

function pickBestMapping(paths: Pt[][], fromBox: BBox, toBox: BBox, components: ComponentModel[]): Pt[][] {
	let best: Pt[][] = [];
	let bestScore = -Infinity;
	for (const flipY of [false, true]) {
		const mapped = paths.map(path => path.map(p => mapPointBetweenBoxes(p, fromBox, toBox, flipY)));
		const score = containmentScore(mapped, components);
		if (score > bestScore) {
			bestScore = score;
			best = mapped;
		}
	}
	return bestScore >= 0.45 ? best : [];
}

function containmentScore(paths: Pt[][], components: ComponentModel[]): number {
	const box = pointsBBox(paths.flat());
	if (!box || !components.length)
		return -Infinity;
	const margin = Math.max(20, Math.min(box.maxX - box.minX, box.maxY - box.minY) * 0.03);
	let inside = 0;
	for (const comp of components) {
		const cx = (comp.bbox.minX + comp.bbox.maxX) / 2;
		const cy = (comp.bbox.minY + comp.bbox.maxY) / 2;
		if (cx >= box.minX - margin && cx <= box.maxX + margin && cy >= box.minY - margin && cy <= box.maxY + margin)
			inside++;
	}
	const cover = inside / components.length;
	const sizeRatio = area(box) / Math.max(1, area(componentBox(components) ?? box));
	const sizeScore = sizeRatio >= 0.9 && sizeRatio <= 6 ? 1 : sizeRatio >= 0.5 && sizeRatio <= 12 ? 0.3 : 0;
	return cover * 5 + sizeScore;
}

function componentBox(components: ComponentModel[]): BBox | null {
	const pts: Pt[] = [];
	for (const comp of components) {
		pts.push({ x: comp.bbox.minX, y: comp.bbox.minY });
		pts.push({ x: comp.bbox.maxX, y: comp.bbox.maxY });
	}
	return pointsBBox(pts);
}

function area(box: BBox): number {
	return Math.max(0, box.maxX - box.minX) * Math.max(0, box.maxY - box.minY);
}

async function polygonPoints(polygon: IPCB_Polygon): Promise<Pt[]> {
	try {
		const points = await polygon.discretize({ tolerance: 20 } as IPCB_DiscretizeOptions);
		if (points && points.length >= 2)
			return points.map(point => ({ x: point.x, y: point.y }));
	}
	catch {
		// 离散化失败时改读直线源数据。
	}
	return pointsFromSource(polygon.getSource());
}

function pointsFromSource(source: Array<number | string>): Pt[] {
	if (!source?.length)
		return [];
	if (source[0] === 'R') {
		const x = Number(source[1]);
		const y = Number(source[2]);
		const w = Number(source[3]);
		const h = Number(source[4]);
		if (![x, y, w, h].every(Number.isFinite))
			return [];
		return [
			{ x, y },
			{ x: x + w, y },
			{ x: x + w, y: y + h },
			{ x, y: y + h },
			{ x, y },
		];
	}
	if (source[0] === 'CIRCLE') {
		const cx = Number(source[1]);
		const cy = Number(source[2]);
		const radius = Number(source[3]);
		if (![cx, cy, radius].every(Number.isFinite))
			return [];
		const points: Pt[] = [];
		for (let i = 0; i <= 24; i++) {
			const angle = (i / 24) * Math.PI * 2;
			points.push({ x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
		}
		return points;
	}
	const points: Pt[] = [];
	let mode: 'L' | 'ARC' | 'C' | null = null;
	let buf: number[] = [];
	const flushLine = () => {
		for (let i = 0; i + 1 < buf.length; i += 2)
			points.push({ x: buf[i], y: buf[i + 1] });
		buf = buf.length >= 2 ? buf.slice(-2) : [];
	};
	for (const token of source) {
		if (token === 'L' || token === 'ARC' || token === 'CARC' || token === 'C') {
			if (mode === 'L' || mode === null)
				flushLine();
			mode = token === 'CARC' ? 'ARC' : token;
			continue;
		}
		if (typeof token !== 'number') {
			mode = null;
			buf = [];
			continue;
		}
		buf.push(token);
		if (mode === 'ARC' && buf.length >= 5) {
			const [x1, y1, angle, x2, y2] = buf;
			const arc = sampleArc(x1, y1, x2, y2, angle);
			if (points.length === 0)
				points.push(...arc);
			else
				points.push(...arc.slice(1));
			buf = [x2, y2];
		}
		else if (mode === 'C' && buf.length >= 8) {
			for (let i = 0; i + 1 < buf.length; i += 2)
				points.push({ x: buf[i], y: buf[i + 1] });
			buf = buf.slice(-2);
		}
	}
	if (mode === 'L' || mode === null)
		flushLine();
	return points;
}

function normalizeBox(box: { minX: number; minY: number; maxX: number; maxY: number } | null | undefined): BBox | null {
	if (!box)
		return null;
	const minX = Math.min(box.minX, box.maxX);
	const maxX = Math.max(box.minX, box.maxX);
	const minY = Math.min(box.minY, box.maxY);
	const maxY = Math.max(box.minY, box.maxY);
	if (![minX, minY, maxX, maxY].every(Number.isFinite))
		return null;
	if (maxX - minX < 1e-6 && maxY - minY < 1e-6)
		return null;
	return { minX, minY, maxX, maxY };
}

function boxAsPath(box: BBox): Pt[][] {
	return [[
		{ x: box.minX, y: box.minY },
		{ x: box.maxX, y: box.minY },
		{ x: box.maxX, y: box.maxY },
		{ x: box.minX, y: box.maxY },
		{ x: box.minX, y: box.minY },
	]];
}

function anchorBox(x: number, y: number): BBox {
	return { minX: x - 20, minY: y - 20, maxX: x + 20, maxY: y + 20 };
}

function textOf(value: unknown): string {
	if (typeof value === 'string')
		return value.trim();
	if (typeof value === 'number' || typeof value === 'boolean')
		return String(value);
	return '';
}

function stringifyRecord(value: Record<string, string | number | boolean> | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (!value)
		return out;
	for (const [key, item] of Object.entries(value)) {
		const text = textOf(item);
		if (text)
			out[key] = text;
	}
	return out;
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out = Array.from({ length: items.length }) as R[];
	let cursor = 0;
	const workers = Math.max(1, Math.min(limit, items.length));
	async function worker(): Promise<void> {
		for (;;) {
			const index = cursor++;
			if (index >= items.length)
				return;
			out[index] = await fn(items[index]);
		}
	}
	await Promise.all(Array.from({ length: workers }, () => worker()));
	return out;
}
