import type { BBox, Pt } from './model';

export interface PadLike {
	padNumber: string;
	x: number;
	y: number;
	rotation: number;
	shape: unknown;
}

export interface LocalPad {
	padNumber: string;
	x: number;
	y: number;
}

interface Pair {
	lx: number;
	ly: number;
	wx: number;
	wy: number;
}

export function area(box: BBox): number {
	return Math.max(0, box.maxX - box.minX) * Math.max(0, box.maxY - box.minY);
}

export function expand(box: BBox, pad: number): BBox {
	return {
		minX: box.minX - pad,
		minY: box.minY - pad,
		maxX: box.maxX + pad,
		maxY: box.maxY + pad,
	};
}

export function ensureMin(box: BBox, min = 12): BBox {
	let { minX, minY, maxX, maxY } = box;
	if (maxX - minX < min) {
		const c = (minX + maxX) / 2;
		minX = c - min / 2;
		maxX = c + min / 2;
	}
	if (maxY - minY < min) {
		const c = (minY + maxY) / 2;
		minY = c - min / 2;
		maxY = c + min / 2;
	}
	return { minX, minY, maxX, maxY };
}

export function pointsBBox(points: Pt[]): BBox | null {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const p of points) {
		if (!Number.isFinite(p.x) || !Number.isFinite(p.y))
			continue;
		minX = Math.min(minX, p.x);
		minY = Math.min(minY, p.y);
		maxX = Math.max(maxX, p.x);
		maxY = Math.max(maxY, p.y);
	}
	if (!Number.isFinite(minX))
		return null;
	return { minX, minY, maxX, maxY };
}

/** 焊盘外形数组来自 EPCB_PrimitivePadShapeType 的实际取值，不是枚举成员名。 */
export function padSize(shape: unknown): { w: number; h: number } {
	if (!Array.isArray(shape) || shape.length < 2)
		return { w: 20, h: 20 };
	const kind = String(shape[0]);
	if (kind === 'NGON' || kind === 'REGULAR_POLYGON') {
		const d = Number(shape[1]) || 20;
		return { w: d, h: d };
	}
	if (kind === 'POLYGON' || kind === 'POLYLINE_COMPLEX_POLYGON')
		return { w: 40, h: 40 };
	const w = Number(shape[1]);
	const h = Number(shape[2]);
	return {
		w: Number.isFinite(w) && w > 0 ? w : 20,
		h: Number.isFinite(h) && h > 0 ? h : (Number.isFinite(w) && w > 0 ? w : 20),
	};
}

export function padsBBox(pads: PadLike[]): BBox | null {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let count = 0;
	for (const pad of pads) {
		if (!Number.isFinite(pad.x) || !Number.isFinite(pad.y))
			continue;
		const { w, h } = padSize(pad.shape);
		const rad = (pad.rotation || 0) * Math.PI / 180;
		const c = Math.abs(Math.cos(rad));
		const s = Math.abs(Math.sin(rad));
		const hw = (w * c + h * s) / 2;
		const hh = (w * s + h * c) / 2;
		minX = Math.min(minX, pad.x - hw);
		maxX = Math.max(maxX, pad.x + hw);
		minY = Math.min(minY, pad.y - hh);
		maxY = Math.max(maxY, pad.y + hh);
		count++;
	}
	if (!count)
		return null;
	return { minX, minY, maxX, maxY };
}

function overlapRatio(a: BBox, b: BBox): number {
	const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
	const h = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
	if (w <= 0 || h <= 0)
		return 0;
	const small = Math.min(area(a), area(b));
	if (small <= 0)
		return 0;
	return (w * h) / small;
}

/**
 * 丝印本体和焊盘包围盒对得上时用本体（更接近实物外形），对不上就用焊盘。
 */
export function preferBody(body: BBox | null, pads: BBox | null): BBox | null {
	if (!body)
		return pads;
	if (!pads)
		return body;
	if (overlapRatio(body, pads) < 0.3)
		return pads;
	const bodyArea = area(body);
	const padArea = area(pads);
	if (padArea > 0 && (bodyArea > padArea * 8 || bodyArea < padArea * 0.12))
		return pads;
	return body;
}

/**
 * 用封装本地焊盘和板上焊盘对齐，推出镜像、旋转和平移。
 * 至少要两颗不重合的焊盘；平均误差超过 8 mil 视为失败。
 */
export function fitTransform(pairs: Pair[]): ((x: number, y: number) => Pt) | null {
	const usable = pairs.filter(p => [p.lx, p.ly, p.wx, p.wy].every(Number.isFinite));
	if (usable.length < 2)
		return null;
	const origin = usable[0];
	let other = usable[1];
	for (const pair of usable) {
		if (Math.hypot(pair.lx - origin.lx, pair.ly - origin.ly) > 1) {
			other = pair;
			break;
		}
	}
	if (Math.hypot(other.lx - origin.lx, other.ly - origin.ly) <= 1)
		return null;

	const mirrors: Array<(x: number, y: number) => Pt> = [
		(x, y) => ({ x, y }),
		(x, y) => ({ x: -x, y }),
		(x, y) => ({ x, y: -y }),
	];
	let best: { err: number; apply: (x: number, y: number) => Pt } | null = null;

	for (const mirror of mirrors) {
		const a = mirror(origin.lx, origin.ly);
		const b = mirror(other.lx, other.ly);
		const ang = Math.atan2(other.wy - origin.wy, other.wx - origin.wx) - Math.atan2(b.y - a.y, b.x - a.x);
		const cos = Math.cos(ang);
		const sin = Math.sin(ang);
		const rot = (x: number, y: number) => ({ x: x * cos - y * sin, y: x * sin + y * cos });
		const ar = rot(a.x, a.y);
		const tx = origin.wx - ar.x;
		const ty = origin.wy - ar.y;
		let err = 0;
		for (const pair of usable) {
			const local = mirror(pair.lx, pair.ly);
			const world = rot(local.x, local.y);
			err += Math.hypot(world.x + tx - pair.wx, world.y + ty - pair.wy);
		}
		err /= usable.length;
		const apply = (x: number, y: number) => {
			const local = mirror(x, y);
			const world = rot(local.x, local.y);
			return { x: world.x + tx, y: world.y + ty };
		};
		if (!best || err < best.err)
			best = { err, apply };
	}

	if (!best || best.err > 8)
		return null;
	return best.apply;
}

export function transformBBox(box: BBox, apply: (x: number, y: number) => Pt): BBox {
	const corners = [
		[box.minX, box.minY],
		[box.maxX, box.minY],
		[box.maxX, box.maxY],
		[box.minX, box.maxY],
	];
	const points = corners.map(([x, y]) => apply(x, y));
	return pointsBBox(points) ?? box;
}

export function matchPads(local: LocalPad[], world: PadLike[]): Pair[] {
	const byNumber = new Map<string, PadLike>();
	for (const pad of world) {
		if (pad.padNumber)
			byNumber.set(pad.padNumber, pad);
	}
	const pairs: Pair[] = [];
	for (const pad of local) {
		const placed = byNumber.get(pad.padNumber);
		if (!placed)
			continue;
		pairs.push({ lx: pad.x, ly: pad.y, wx: placed.x, wy: placed.y });
	}
	return pairs;
}

/**
 * 把离散出的板框折线拟合进编辑器给出的官方 BBox。
 * 源多边形可能是 SVG Y 向下，也可能单位不同；目标 BBox 与器件 getPrimitivesBBox 一致。
 */
export function fitPathsToBox(paths: Pt[][], target: BBox): Pt[][] {
	const usable = paths.filter(path => path.length >= 2);
	if (!usable.length)
		return [];

	const variants: Pt[][][] = [
		usable,
		usable.map(path => path.map(p => ({ x: p.x, y: -p.y }))),
		usable.map(path => path.map(p => ({ x: -p.x, y: p.y }))),
		usable.map(path => path.map(p => ({ x: -p.x, y: -p.y }))),
	];

	let best: Pt[][] = [];
	let bestErr = Infinity;
	for (const variant of variants) {
		const src = pointsBBox(variant.flat());
		if (!src)
			continue;
		const mapped = mapBoxToBox(variant, src, target, false);
		const mappedFlip = mapBoxToBox(variant, src, target, true);
		for (const candidate of [mapped, mappedFlip]) {
			const got = pointsBBox(candidate.flat());
			if (!got)
				continue;
			const err = Math.abs(got.minX - target.minX)
				+ Math.abs(got.minY - target.minY)
				+ Math.abs(got.maxX - target.maxX)
				+ Math.abs(got.maxY - target.maxY);
			if (err < bestErr) {
				bestErr = err;
				best = candidate;
			}
		}
	}
	return best;
}

function mapBoxToBox(paths: Pt[][], src: BBox, dst: BBox, flipY: boolean): Pt[][] {
	return paths.map(path => path.map(p => mapPointBetweenBoxes(p, src, dst, flipY)));
}

export function mapPointBetweenBoxes(point: Pt, src: BBox, dst: BBox, flipY = false): Pt {
	const srcW = Math.max(1e-9, src.maxX - src.minX);
	const srcH = Math.max(1e-9, src.maxY - src.minY);
	const nx = (point.x - src.minX) / srcW;
	const ny = (point.y - src.minY) / srcH;
	return {
		x: dst.minX + nx * (dst.maxX - dst.minX),
		y: flipY ? dst.maxY - ny * (dst.maxY - dst.minY) : dst.minY + ny * (dst.maxY - dst.minY),
	};
}

/** @deprecated 保留给旧测试；新逻辑用 fitPathsToBox */
export function orientOutline(polyPaths: Pt[][], cartesianPaths: Pt[][], markers: Pt[]): Pt[][] {
	const merged = [...polyPaths, ...cartesianPaths].filter(path => path.length >= 2);
	const markerBox = pointsBBox(markers);
	if (!merged.length)
		return [];
	if (!markerBox)
		return merged;
	const pad = Math.max(40, Math.max(markerBox.maxX - markerBox.minX, markerBox.maxY - markerBox.minY) * 0.08);
	return fitPathsToBox(merged, expand(markerBox, pad));
}

/** 起点、终点和夹角（度，逆时针为正）采样成折线。坐标与器件相同，Y 向上。 */
export function sampleArc(x1: number, y1: number, x2: number, y2: number, angleDeg: number): Pt[] {
	const theta = angleDeg * Math.PI / 180;
	if (!Number.isFinite(theta) || Math.abs(theta) < 0.5 * Math.PI / 180)
		return [{ x: x1, y: y1 }, { x: x2, y: y2 }];
	const dx = x2 - x1;
	const dy = y2 - y1;
	const chord = Math.hypot(dx, dy);
	if (chord < 1e-6)
		return [{ x: x1, y: y1 }];
	const signedR = chord / (2 * Math.sin(theta / 2));
	const signedH = Math.sqrt(Math.max(0, signedR * signedR - (chord * chord) / 4));
	const side = theta >= 0 ? 1 : -1;
	const major = Math.abs(theta) > Math.PI ? -1 : 1;
	const mx = (x1 + x2) / 2;
	const my = (y1 + y2) / 2;
	const ox = (dy / chord) * signedH * side * major;
	const oy = (-dx / chord) * signedH * side * major;
	const cx = mx - ox;
	const cy = my - oy;
	const radius = Math.abs(signedR);
	const a0 = Math.atan2(y1 - cy, x1 - cx);
	const steps = Math.max(4, Math.ceil(Math.abs(theta) / (Math.PI / 18)));
	const points: Pt[] = [];
	for (let i = 0; i <= steps; i++) {
		const a = a0 + theta * (i / steps);
		points.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
	}
	return points;
}
