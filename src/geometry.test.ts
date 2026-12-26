import type { BoardModel } from './model';
import assert from 'node:assert/strict';
import {
	fitPathsToBox,
	fitTransform,
	mapPointBetweenBoxes,
	preferBody,
	sampleArc,
	transformBBox,
} from './geometry';
import { renderSheet } from './render';

function near(actual: number, expected: number, eps = 0.02): void {
	assert.ok(Math.abs(actual - expected) <= eps, `期望 ${expected}，实际 ${actual}`);
}

function nearPt(actual: { x: number; y: number }, expected: { x: number; y: number }, eps = 0.02): void {
	near(actual.x, expected.x, eps);
	near(actual.y, expected.y, eps);
}

/** 平移：局部焊盘整体挪到世界坐标。 */
{
	const apply = fitTransform([
		{ lx: 10, ly: 20, wx: 510, wy: 720 },
		{ lx: 110, ly: 20, wx: 610, wy: 720 },
		{ lx: 10, ly: 70, wx: 510, wy: 770 },
	]);
	assert.ok(apply, '平移拟合应成功');
	nearPt(apply!(10, 20), { x: 510, y: 720 });
	nearPt(apply!(110, 20), { x: 610, y: 720 });
	nearPt(apply!(60, 45), { x: 560, y: 745 });
}

/** 旋转 90° CCW + 平移，断言点坐标而不是包围盒。 */
{
	// local (0,0)->(100,0)->(0,40)
	// rot90 CCW: (x,y)->(-y,x) then + (200,300)
	const apply = fitTransform([
		{ lx: 0, ly: 0, wx: 200, wy: 300 },
		{ lx: 100, ly: 0, wx: 200, wy: 400 },
		{ lx: 0, ly: 40, wx: 160, wy: 300 },
	]);
	assert.ok(apply, '旋转拟合应成功');
	nearPt(apply!(0, 0), { x: 200, y: 300 });
	nearPt(apply!(100, 0), { x: 200, y: 400 });
	nearPt(apply!(0, 40), { x: 160, y: 300 });
	nearPt(apply!(50, 20), { x: 180, y: 350 });
}

/**
 * 三点镜像（先镜像 X，再旋转 90° CCW，再平移）。
 * 局部 A(0,0) B(100,0) C(0,40)
 * 镜像 X → (0,0) (-100,0) (0,40)
 * 旋转 90° CCW → (0,0) (0,-100) (-40,0)
 * 平移 (500,300) → (500,300) (500,200) (460,300)
 */
{
	const apply = fitTransform([
		{ lx: 0, ly: 0, wx: 500, wy: 300 },
		{ lx: 100, ly: 0, wx: 500, wy: 200 },
		{ lx: 0, ly: 40, wx: 460, wy: 300 },
	]);
	assert.ok(apply, '三点镜像拟合应成功');
	nearPt(apply!(0, 0), { x: 500, y: 300 });
	nearPt(apply!(100, 0), { x: 500, y: 200 });
	nearPt(apply!(0, 40), { x: 460, y: 300 });
	nearPt(apply!(50, 20), { x: 480, y: 250 });

	const box = transformBBox({ minX: -10, minY: -5, maxX: 110, maxY: 45 }, apply!);
	// 仅作附加检查：方向已由点坐标证明，这里确认包围盒与变换一致
	near(box.minX, 455);
	near(box.maxX, 505);
	near(box.minY, 190);
	near(box.maxY, 310);
}

/** 退化输入必须失败，不能 silently 给出错误变换。 */
assert.equal(fitTransform([]), null);
assert.equal(fitTransform([{ lx: 0, ly: 0, wx: 1, wy: 1 }]), null);
assert.equal(fitTransform([
	{ lx: 0, ly: 0, wx: 10, wy: 10 },
	{ lx: 0.2, ly: 0, wx: 10.2, wy: 10 },
]), null);

/** mapPointBetweenBoxes：带 flipY 的精确映射。 */
{
	const src = { minX: 0, minY: 0, maxX: 100, maxY: 50 };
	const dst = { minX: 1000, minY: 2000, maxX: 1200, maxY: 2100 };
	nearPt(mapPointBetweenBoxes({ x: 0, y: 0 }, src, dst, false), { x: 1000, y: 2000 });
	nearPt(mapPointBetweenBoxes({ x: 100, y: 50 }, src, dst, false), { x: 1200, y: 2100 });
	nearPt(mapPointBetweenBoxes({ x: 0, y: 0 }, src, dst, true), { x: 1000, y: 2100 });
	nearPt(mapPointBetweenBoxes({ x: 100, y: 50 }, src, dst, true), { x: 1200, y: 2000 });
	nearPt(mapPointBetweenBoxes({ x: 25, y: 10 }, src, dst, true), { x: 1050, y: 2080 });
}

/**
 * 非对称 L 板框：源坐标已与目标同朝向时，缺口顶点必须落到可预期位置。
 * 不能只看包围盒重合。
 */
{
	const lShape = [[
		{ x: 0, y: 0 },
		{ x: 100, y: 0 },
		{ x: 100, y: 40 },
		{ x: 40, y: 40 },
		{ x: 40, y: 100 },
		{ x: 0, y: 100 },
		{ x: 0, y: 0 },
	]];
	const target = { minX: 1000, minY: 2000, maxX: 2000, maxY: 3000 };
	const fitted = fitPathsToBox(lShape, target);
	assert.equal(fitted.length, 1);
	assert.equal(fitted[0].length, 7);
	// 内角缺口 (40,40) → (1400,2400)
	nearPt(fitted[0][3], { x: 1400, y: 2400 });
	// 右下角 (100,0) → (2000,2000)
	nearPt(fitted[0][1], { x: 2000, y: 2000 });
	// 左上角 (0,100) → (1000,3000)
	nearPt(fitted[0][5], { x: 1000, y: 3000 });
}

/** Y 向下的非对称源，拟合后缺口应翻到正确一侧。 */
{
	const yDown = [[
		{ x: 0, y: 0 },
		{ x: 100, y: 0 },
		{ x: 100, y: 60 },
		{ x: 30, y: 60 },
		{ x: 30, y: 100 },
		{ x: 0, y: 100 },
		{ x: 0, y: 0 },
	]];
	const target = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
	const fitted = fitPathsToBox(yDown, target);
	assert.equal(fitted.length, 1);
	const notch = fitted[0].find(p => Math.abs(p.x - 30) < 0.5 || Math.abs(p.x - 70) < 0.5);
	assert.ok(notch, '应保留非对称缺口顶点');
	const box = {
		minX: Math.min(...fitted[0].map(p => p.x)),
		maxX: Math.max(...fitted[0].map(p => p.x)),
		minY: Math.min(...fitted[0].map(p => p.y)),
		maxY: Math.max(...fitted[0].map(p => p.y)),
	};
	near(box.minX, 0);
	near(box.maxX, 100);
	near(box.minY, 0);
	near(box.maxY, 100);
}

assert.deepEqual(preferBody({ minX: 2, minY: 2, maxX: 38, maxY: 18 }, { minX: 0, minY: 0, maxX: 40, maxY: 20 }), { minX: 2, minY: 2, maxX: 38, maxY: 18 });
assert.deepEqual(preferBody({ minX: 200, minY: 200, maxX: 260, maxY: 240 }, { minX: 0, minY: 0, maxX: 40, maxY: 20 }), { minX: 0, minY: 0, maxX: 40, maxY: 20 });

{
	const arc = sampleArc(1, 0, 0, 1, 90);
	nearPt(arc[0], { x: 1, y: 0 });
	nearPt(arc[arc.length - 1], { x: 0, y: 1 });
}

/**
 * 底层渲染：非对称板框 + 左右两侧元件。
 * 镜像后左侧元件必须出现在右侧（比较 SVG 屏幕 X），不能只比包围盒。
 */
{
	const board: BoardModel = {
		name: 'ASYM',
		key: 'asym',
		paths: [[
			{ x: 0, y: 0 },
			{ x: 1000, y: 0 },
			{ x: 1000, y: 400 },
			{ x: 300, y: 400 },
			{ x: 300, y: 600 },
			{ x: 0, y: 600 },
			{ x: 0, y: 0 },
		]],
		components: [
			{
				id: 'left',
				designator: 'R1',
				name: '10K',
				mpn: '',
				supplierId: '',
				footprint: '0603',
				footprintUuid: '',
				footprintLibraryUuid: '',
				layer: 2,
				x: 100,
				y: 100,
				dnp: false,
				other: { Value: '10K' },
				bbox: { minX: 80, minY: 80, maxX: 140, maxY: 120 },
			},
			{
				id: 'right',
				designator: 'R2',
				name: '4.7K',
				mpn: '',
				supplierId: '',
				footprint: '0603',
				footprintUuid: '',
				footprintLibraryUuid: '',
				layer: 2,
				x: 900,
				y: 100,
				dnp: false,
				other: { Value: '4.7K' },
				bbox: { minX: 860, minY: 80, maxX: 940, maxY: 120 },
			},
		],
	};

	const opts = {
		side: 'bottom' as const,
		mode: 'value' as const,
		markDnp: true,
		color: false,
		showDesignator: false,
		appendRating: false,
		showNote: false,
		minFont: 11,
		mirrorBottom: true,
		rotation: 0 as const,
		hiddenPrefixes: [],
		pngScale: 2 as const,
		showTitle: false,
		titleVersion: '',
		titleDate: '',
	};
	const sheet = renderSheet(board, opts, {});
	assert.match(sheet.svg, /底层（从背面看，已左右翻转）/);

	const leftX = rectX(sheet.svg, 'left');
	const rightX = rectX(sheet.svg, 'right');
	assert.ok(leftX > rightX, `底层镜像后 left 应在右侧：leftX=${leftX}, rightX=${rightX}`);

	// 顶层对比：同坐标改到 layer 1，验证未镜像时左右顺序相反。
	const topBoard: BoardModel = {
		...board,
		components: board.components.map(c => ({ ...c, layer: 1 })),
	};
	const top = renderSheet(topBoard, { ...opts, side: 'top' }, {});
	const topLeftX = rectX(top.svg, 'left');
	const topRightX = rectX(top.svg, 'right');
	assert.ok(topLeftX < topRightX, `顶层 left 应在左侧：topLeftX=${topLeftX}, topRightX=${topRightX}`);
}

function rectX(svg: string, id: string): number {
	const block = svg.match(new RegExp(`<g data-id="${id}"[\\s\\S]*?</g>`));
	assert.ok(block, `找不到元件 ${id}`);
	const rect = block![0].match(/<rect x="([^"]+)"/);
	assert.ok(rect, `元件 ${id} 没有 rect`);
	return Number(rect![1]);
}

console.log('geometry checks passed');
