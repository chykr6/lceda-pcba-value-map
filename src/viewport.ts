import type { Pt } from './model';

export interface Camera {
	scale: number;
	x: number;
	y: number;
}

export interface Size {
	w: number;
	h: number;
}

export interface ViewAnchor {
	scale: number;
	/** 视口中心对应的内容横向比例。 */
	u: number;
	/** 视口中心对应的内容纵向比例。 */
	v: number;
}

export const DRAG_THRESHOLD_PX = 4;
export const MIN_SCALE = 0.05;
export const MAX_SCALE = 16;

export type PointerAction = 'pan' | 'select' | 'clear' | 'ignore';

/**
 * 屏幕坐标 = 内容坐标 * scale + 平移。
 * 缩放时指针下的内容点保持不动。
 */
export function zoomAt(camera: Camera, pointerX: number, pointerY: number, factor: number): Camera {
	if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY))
		throw new Error('缩放中心必须是有限坐标');
	if (!Number.isFinite(factor) || factor <= 0)
		throw new Error('缩放倍数必须是正有限数');
	if (!Number.isFinite(camera.scale) || camera.scale <= 0)
		throw new Error('当前缩放无效');
	const scale = clamp(camera.scale * factor, MIN_SCALE, MAX_SCALE);
	const worldX = (pointerX - camera.x) / camera.scale;
	const worldY = (pointerY - camera.y) / camera.scale;
	return {
		scale,
		x: pointerX - worldX * scale,
		y: pointerY - worldY * scale,
	};
}

export function zoomAroundCenter(camera: Camera, viewport: Size, factor: number): Camera {
	return zoomAt(camera, viewport.w / 2, viewport.h / 2, factor);
}

export function panBy(camera: Camera, dx: number, dy: number): Camera {
	if (!Number.isFinite(dx) || !Number.isFinite(dy))
		throw new Error('平移量必须是有限数字');
	return { scale: camera.scale, x: camera.x + dx, y: camera.y + dy };
}

export function worldAt(camera: Camera, screenX: number, screenY: number): Pt {
	if (!Number.isFinite(camera.scale) || camera.scale <= 0)
		throw new Error('当前缩放无效');
	return {
		x: (screenX - camera.x) / camera.scale,
		y: (screenY - camera.y) / camera.scale,
	};
}

export function fitCamera(viewport: Size, content: Size, padding: number): Camera {
	const availW = Math.max(1, viewport.w - padding * 2);
	const availH = Math.max(1, viewport.h - padding * 2);
	const scale = clamp(
		Math.min(availW / Math.max(content.w, 1), availH / Math.max(content.h, 1)),
		MIN_SCALE,
		MAX_SCALE,
	);
	return {
		scale,
		x: (viewport.w - content.w * scale) / 2,
		y: (viewport.h - content.h * scale) / 2,
	};
}

export function identityCamera(viewport: Size, content: Size): Camera {
	return {
		scale: 1,
		x: (viewport.w - content.w) / 2,
		y: (viewport.h - content.h) / 2,
	};
}

export function captureAnchor(camera: Camera, viewport: Size, content: Size): ViewAnchor {
	const center = worldAt(camera, viewport.w / 2, viewport.h / 2);
	return {
		scale: camera.scale,
		u: content.w > 0 ? center.x / content.w : 0.5,
		v: content.h > 0 ? center.y / content.h : 0.5,
	};
}

export function cameraFromAnchor(anchor: ViewAnchor, viewport: Size, content: Size): Camera {
	if (!Number.isFinite(anchor.scale) || anchor.scale <= 0)
		throw new Error('视口锚点缩放无效');
	const worldX = anchor.u * content.w;
	const worldY = anchor.v * content.h;
	return {
		scale: anchor.scale,
		x: viewport.w / 2 - worldX * anchor.scale,
		y: viewport.h / 2 - worldY * anchor.scale,
	};
}

/**
 * 超过阈值才算拖动。左键短按在元件上是选择，点空白是清除；
 * 中键短按不选择。拖动一律平移，避免松手时误选。
 */
export function classifyPointer(input: { button: number; distance: number; targetIsPart: boolean }): PointerAction {
	if (!Number.isFinite(input.distance) || input.distance < 0)
		throw new Error('拖动距离无效');
	if (input.button !== 0 && input.button !== 1)
		return 'ignore';
	if (input.distance > DRAG_THRESHOLD_PX)
		return 'pan';
	if (input.button === 1)
		return 'ignore';
	return input.targetIsPart ? 'select' : 'clear';
}

export function retainSelection(
	state: { selectedId: string; highlightKey: string | null },
	next: { ids: readonly string[]; groupKeys: readonly string[] },
): { selectedId: string; highlightKey: string | null } {
	return {
		selectedId: state.selectedId && next.ids.includes(state.selectedId) ? state.selectedId : '',
		highlightKey: state.highlightKey && next.groupKeys.includes(state.highlightKey) ? state.highlightKey : null,
	};
}

/** 导出必须使用宿主图纸原文，不能带上预览缩放或高亮。 */
export function svgForExport(view: { svg: string }): string {
	return view.svg;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}
