import type { LabelTurn, PartOverride, Pt } from './model';
import type { ViewPose } from './view-transform';
import { poseVector, unposeVector } from './view-transform';

/** 方向按钮每次移动的板坐标距离。预览缩放不改变这个数。 */
export const NUDGE_MIL = 20;

export const MAX_OFFSET_MIL = 10000;

export const MIN_LABEL_FONT = 6;

export const MAX_LABEL_FONT = 36;

export type NudgeDirection = 'left' | 'right' | 'up' | 'down';

/**
 * 把板坐标偏移换成当前图纸的屏幕位移。
 * 屏幕 Y 向下，板坐标 Y 向上，所以纵向取反。
 */
export function offsetToScreen(offset: Pt, pose: ViewPose, scale: number): Pt {
	if (!Number.isFinite(scale) || scale <= 0)
		throw new Error('图纸比例无效，不能换算标签偏移');
	if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y))
		throw new Error('标签偏移必须是有限数字');
	const posed = poseVector(offset, pose);
	return { x: posed.x * scale, y: -posed.y * scale };
}

/** 按当前视图方向移动，再换回镜像和旋转之前的板坐标。 */
export function nudgeOffset(offset: Pt, direction: NudgeDirection, pose: ViewPose, step = NUDGE_MIL): Pt {
	if (!Number.isFinite(step) || step <= 0)
		throw new Error('微调步长必须是正数');
	if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y))
		throw new Error('标签偏移必须是有限数字');
	const view = viewStep(direction, step);
	const delta = unposeVector(view, pose);
	return { x: offset.x + delta.x, y: offset.y + delta.y };
}

export function normalizeOverride(override: PartOverride): PartOverride | null {
	const next: PartOverride = {};
	if (typeof override.text === 'string')
		next.text = override.text;
	if (typeof override.dnp === 'boolean')
		next.dnp = override.dnp;
	if (override.labelRotation !== undefined)
		next.labelRotation = override.labelRotation;
	if (typeof override.offsetX === 'number' && override.offsetX !== 0)
		next.offsetX = override.offsetX;
	if (typeof override.offsetY === 'number' && override.offsetY !== 0)
		next.offsetY = override.offsetY;
	if (typeof override.fontSize === 'number')
		next.fontSize = override.fontSize;
	return Object.keys(next).length ? next : null;
}

export function isLabelTurn(value: unknown): value is LabelTurn {
	return value === 0 || value === 90;
}

export function assertOffsetMil(value: number, field: string): number {
	if (!Number.isFinite(value) || Math.abs(value) > MAX_OFFSET_MIL)
		throw new Error(`${field} 必须是 ±${MAX_OFFSET_MIL} mil 以内的有限数字`);
	return value;
}

export function assertLabelFont(value: number): number {
	if (!Number.isFinite(value) || value < MIN_LABEL_FONT || value > MAX_LABEL_FONT)
		throw new Error(`独立字号必须在 ${MIN_LABEL_FONT} 到 ${MAX_LABEL_FONT} 之间`);
	return value;
}

function viewStep(direction: NudgeDirection, step: number): Pt {
	switch (direction) {
		case 'left':
			return { x: -step, y: 0 };
		case 'right':
			return { x: step, y: 0 };
		case 'up':
			return { x: 0, y: step };
		case 'down':
			return { x: 0, y: -step };
		default: {
			const unexpected: never = direction;
			throw new Error(`未知微调方向：${String(unexpected)}`);
		}
	}
}
