import type { LocalPad, PadLike } from './geometry';
import type { BBox, BoardModel, ComponentModel, Pt } from './model';
import {
	ensureMin,
	expand,
	fitTransform,

	matchPads,
	orientOutline,

	padsBBox,
	preferBody,
	sampleArc,
	transformBBox,
} from './geometry';
import { detectDnp } from './label';

/**
 * 读取当前 PCB。几何和属性都走扩展 API：
 * 器件用 PCB_PrimitiveComponent，本体用 LIB_Footprint.getGeometry，
 * 板框用板框层折线的 discretize，再用器件位置决定 Y 轴朝向。
 */
export async function collectBoard(): Promise<BoardModel | null> {
	const info = await eda.dmt_Pcb.getCurrentPcbInfo();
	if (!info)
		return null;

	const components = await eda.pcb_PrimitiveComponent.getAll();
	const [models, paths] = await Promise.all([
		mapPool(components, 16, component => readComponent(component)),
		readOutline(components.map(component => ({ x: component.getState_X(), y: component.getState_Y() }))),
	]);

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
	const chosen = preferBody(bodyBox, padBox) ?? anchorBox(component.getState_X(), component.getState_Y());
	return {
		id: component.getState_PrimitiveId(),
		designator: textOf(component.getState_Designator()),
		name,
		mpn: textOf(component.getState_ManufacturerId()),
		supplierId: textOf(component.getState_SupplierId()),
		footprint: textOf(footprint?.name),
		layer: component.getState_Layer() === EPCB_LayerId.BOTTOM ? 2 : 1,
		x: component.getState_X(),
		y: component.getState_Y(),
		dnp: detectDnp(component.getState_AddIntoBom(), name, other),
		other,
		bbox: ensureMin(expand(chosen, 2)),
	};
}

const geometryCache = new Map<string, Promise<ILIB_FootprintGeometry | undefined>>();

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

async function readOutline(markers: Pt[]): Promise<Pt[][]> {
	const layer = EPCB_LayerId.BOARD_OUTLINE;
	const [polylines, lines, arcs] = await Promise.all([
		eda.pcb_PrimitivePolyline.getAll(undefined, layer).catch(() => []),
		eda.pcb_PrimitiveLine.getAll(undefined, layer).catch(() => []),
		eda.pcb_PrimitiveArc.getAll(undefined, layer).catch(() => []),
	]);
	const polyPaths: Pt[][] = [];
	for (const polyline of polylines) {
		const points = await polygonPoints(polyline.getState_Polygon());
		if (points.length >= 2)
			polyPaths.push(points);
	}
	const cartesian: Pt[][] = [];
	for (const line of lines) {
		cartesian.push([
			{ x: line.getState_StartX(), y: line.getState_StartY() },
			{ x: line.getState_EndX(), y: line.getState_EndY() },
		]);
	}
	for (const arc of arcs) {
		cartesian.push(sampleArc(
			arc.getState_StartX(),
			arc.getState_StartY(),
			arc.getState_EndX(),
			arc.getState_EndY(),
			arc.getState_ArcAngle(),
		));
	}
	return orientOutline(polyPaths, cartesian, markers);
}

async function polygonPoints(polygon: IPCB_Polygon): Promise<Pt[]> {
	try {
		const points = await polygon.discretize({ step: 15, tolerance: 15 } as IPCB_DiscretizeOptions);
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
	const numbers: number[] = [];
	for (const token of source) {
		if (token === 'L')
			continue;
		if (typeof token !== 'number')
			return [];
		numbers.push(token);
	}
	const points: Pt[] = [];
	for (let i = 0; i + 1 < numbers.length; i += 2)
		points.push({ x: numbers[i], y: numbers[i + 1] });
	return points;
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
	const out = Array.from({ length: items.length });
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
