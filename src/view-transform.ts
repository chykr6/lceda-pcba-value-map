import type { BBox, Pt, QuarterTurn } from './model';
import { pointsBBox } from './geometry';

/** 预览用的板级朝向。镜像在旋转之前，绕内容中心，坐标系 Y 向上。 */
export interface ViewPose {
	mirrorX: boolean;
	rotation: QuarterTurn;
}

export function posePoint(point: Pt, content: BBox, pose: ViewPose): Pt {
	const cx = (content.minX + content.maxX) / 2;
	const cy = (content.minY + content.maxY) / 2;
	const x = pose.mirrorX ? content.minX + content.maxX - point.x : point.x;
	const turned = rotateQuarter(x - cx, point.y - cy, pose.rotation);
	return { x: turned.x + cx, y: turned.y + cy };
}

/** 平移向量：先左右镜像，再绕原点旋转。不随预览缩放变化。 */
export function poseVector(vector: Pt, pose: ViewPose): Pt {
	const x = pose.mirrorX ? -vector.x : vector.x;
	return rotateQuarter(x, vector.y, pose.rotation);
}

/** poseVector 的逆变换，把当前视图上的位移换回板坐标。 */
export function unposeVector(vector: Pt, pose: ViewPose): Pt {
	const unrotated = rotateQuarter(vector.x, vector.y, invertQuarter(pose.rotation));
	return {
		x: pose.mirrorX ? -unrotated.x : unrotated.x,
		y: unrotated.y,
	};
}

export function poseBBox(box: BBox, content: BBox, pose: ViewPose): BBox {
	const corners = [
		{ x: box.minX, y: box.minY },
		{ x: box.maxX, y: box.minY },
		{ x: box.maxX, y: box.maxY },
		{ x: box.minX, y: box.maxY },
	].map(corner => posePoint(corner, content, pose));
	const posed = pointsBBox(corners);
	if (!posed)
		throw new Error('变换后的元件框无效');
	return posed;
}

export function poseComponent<T extends { x: number; y: number; bbox: BBox }>(comp: T, content: BBox, pose: ViewPose): T {
	const anchor = posePoint({ x: comp.x, y: comp.y }, content, pose);
	return {
		...comp,
		x: anchor.x,
		y: anchor.y,
		bbox: poseBBox(comp.bbox, content, pose),
	};
}

function invertQuarter(rotation: QuarterTurn): QuarterTurn {
	if (rotation === 90)
		return 270;
	if (rotation === 270)
		return 90;
	return rotation;
}

function rotateQuarter(x: number, y: number, rotation: QuarterTurn): Pt {
	switch (rotation) {
		case 0:
			return { x, y };
		case 90:
			return { x: -y, y: x };
		case 180:
			return { x: -x, y: -y };
		case 270:
			return { x: y, y: -x };
		default: {
			const unexpected: never = rotation;
			throw new Error(`旋转角度必须是 0、90、180 或 270，收到 ${String(unexpected)}`);
		}
	}
}
