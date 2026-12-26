import type { BoardModel, ComponentModel, RenderOptions } from './model';
import type { ViewPose } from './view-transform';
import assert from 'node:assert/strict';
import { hiddenByPrefixes, partMatchesListFilter } from './filter';
import { placementProgress } from './group';
import { contentBounds, FIRST_PANEL_OFFSET, projectBoardPoint, renderSheet } from './render';
import { poseBBox, poseComponent, posePoint } from './view-transform';
import {
	cameraFromAnchor,
	captureAnchor,
	classifyPointer,
	fitCamera,
	identityCamera,
	panBy,
	retainSelection,
	svgForExport,
	worldAt,
	zoomAroundCenter,
	zoomAt,
} from './viewport';

function textTags(svg: string): string[] {
	return svg.match(/<text\b[^>]*>/g) ?? [];
}

function near(actual: number, expected: number, eps = 1e-6): void {
	assert.ok(Math.abs(actual - expected) <= eps, `期望 ${expected}，实际 ${actual}`);
}

function options(patch: Partial<RenderOptions> = {}): RenderOptions {
	return {
		side: 'top',
		mode: 'value',
		markDnp: true,
		color: false,
		showDesignator: false,
		appendRating: true,
		showNote: false,
		minFont: 11,
		mirrorBottom: true,
		rotation: 0,
		hiddenPrefixes: [],
		pngScale: 2,
		showTitle: false,
		titleVersion: '',
		titleDate: '',
		...patch,
	};
}

function component(partial: Partial<ComponentModel> & Pick<ComponentModel, 'id' | 'designator'>): ComponentModel {
	const x = partial.x ?? 100;
	const y = partial.y ?? 50;
	return {
		name: '',
		mpn: '',
		supplierId: '',
		footprint: '0603',
		footprintUuid: '',
		footprintLibraryUuid: '',
		layer: 1,
		x,
		y,
		dnp: false,
		other: {},
		bbox: { minX: x - 20, minY: y - 10, maxX: x + 20, maxY: y + 10 },
		...partial,
	};
}

function board(components: ComponentModel[], name = 'BOARD'): BoardModel {
	return {
		name,
		key: 'board',
		paths: [[
			{ x: 0, y: 0 },
			{ x: 200, y: 0 },
			{ x: 200, y: 100 },
			{ x: 0, y: 100 },
			{ x: 0, y: 0 },
		]],
		components,
	};
}

function rectBox(svg: string, id: string): { x: number; y: number; w: number; h: number } {
	const block = svg.match(new RegExp(`<g data-id="${id}"[\\s\\S]*?</g>`));
	assert.ok(block, `找不到元件 ${id}`);
	const rect = block[0].match(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/);
	assert.ok(rect, `元件 ${id} 没有矩形点击区`);
	return { x: Number(rect[1]), y: Number(rect[2]), w: Number(rect[3]), h: Number(rect[4]) };
}

const content = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
const point = { x: 10, y: 30 };
const expected: Array<{ pose: ViewPose; x: number; y: number }> = [
	{ pose: { mirrorX: false, rotation: 0 }, x: 10, y: 30 },
	{ pose: { mirrorX: false, rotation: 90 }, x: 70, y: 10 },
	{ pose: { mirrorX: false, rotation: 180 }, x: 90, y: 70 },
	{ pose: { mirrorX: false, rotation: 270 }, x: 30, y: 90 },
	{ pose: { mirrorX: true, rotation: 0 }, x: 90, y: 30 },
	{ pose: { mirrorX: true, rotation: 90 }, x: 70, y: 90 },
	{ pose: { mirrorX: true, rotation: 180 }, x: 10, y: 70 },
	{ pose: { mirrorX: true, rotation: 270 }, x: 30, y: 10 },
];

for (const item of expected) {
	const got = posePoint(point, content, item.pose);
	near(got.x, item.x);
	near(got.y, item.y);
	const corner = posePoint({ x: 0, y: 0 }, content, item.pose);
	const boxed = poseBBox({ minX: 0, minY: 0, maxX: 0, maxY: 0 }, content, item.pose);
	near(boxed.minX, corner.x);
	near(boxed.minY, corner.y);
}

{
	const pose: ViewPose = { mirrorX: false, rotation: 90 };
	const posed = poseBBox({ minX: 10, minY: 20, maxX: 50, maxY: 30 }, content, pose);
	near(posed.minX, 70);
	near(posed.maxX, 80);
	near(posed.minY, 10);
	near(posed.maxY, 50);
	const comp = poseComponent({ x: 10, y: 20, bbox: { minX: 10, minY: 20, maxX: 50, maxY: 30 } }, content, pose);
	near(comp.x, posePoint({ x: 10, y: 20 }, content, pose).x);
	near(comp.bbox.minX, posed.minX);
}

{
	const hidden = [
		hiddenByPrefixes('TP12', ['TP']),
		hiddenByPrefixes('tp1', ['tp']),
		hiddenByPrefixes('H1', ['H']),
		hiddenByPrefixes('HDR1', ['H']),
		hiddenByPrefixes('MH1', ['H']),
		hiddenByPrefixes('R1', ['TP', 'H']),
	];
	assert.deepEqual(hidden, [true, true, true, false, false, false]);
}

{
	const sample = board([
		component({ id: 'r1', designator: 'R1', other: { Value: '10kΩ' }, footprint: '0402' }),
		component({ id: 'r2', designator: 'R2', x: 160, other: { Value: '10K' }, footprint: '0603' }),
		component({ id: 'c1', designator: 'C1', x: 80, other: { Value: '100nF' } }),
		component({ id: 'bot', designator: 'R3', layer: 2, x: 40, other: { Value: '10kΩ' } }),
		component({ id: 'tp1', designator: 'TP1', x: 20, name: 'TP' }),
		component({ id: 'h1', designator: 'H1', x: 180, name: 'Hole' }),
		component({ id: 'd1', designator: 'D1', x: 120, dnp: true, name: 'LED', other: { Value: 'DNP' } }),
		component({ id: 'u1', designator: 'U1', name: 'GD32F305RBT6', mpn: 'GD32F305RBT6' }),
		component({ id: 'm1', designator: 'R8', name: '电阻' }),
		component({ id: 'm2', designator: 'R9', name: '电阻' }),
	]);

	const sheet = renderSheet(sample, options(), {});
	const byId = new Map(sheet.parts.map(part => [part.id, part]));
	assert.equal(byId.get('r1')?.groupKey, byId.get('r2')?.groupKey);
	assert.equal(byId.get('r1')?.groupKey, byId.get('bot')?.groupKey);
	assert.notEqual(byId.get('m1')?.groupKey, byId.get('m2')?.groupKey);
	assert.equal(byId.get('m1')?.batchable, false);
	assert.equal(byId.get('m2')?.batchable, false);
	const group = sheet.groups.find(item => item.key === byId.get('r1')?.groupKey);
	assert.ok(group);
	assert.equal(group.total, 3);
	assert.equal(group.top, 2);
	assert.equal(group.bottom, 1);

	const renamed = renderSheet(sample, options({ mode: 'footprint' }), { r1: { text: 'HELLO' } });
	assert.equal(renamed.parts.find(part => part.id === 'r1')?.groupKey, byId.get('r1')?.groupKey);
	assert.equal(renamed.parts.find(part => part.id === 'r1')?.manual, true);
	assert.match(renamed.svg, /HELLO/);
	assert.equal(svgForExport(renamed), renamed.svg);

	const crossed = renderSheet(sample, options({ markDnp: true }), {});
	const plain = renderSheet(sample, options({ markDnp: false }), {});
	assert.equal(crossed.parts.find(part => part.id === 'd1')?.dnp, true);
	assert.equal(plain.parts.find(part => part.id === 'd1')?.dnp, true);
	assert.equal(crossed.progress.placeable, plain.progress.placeable);
	assert.match(crossed.svg, /stroke="#161616"/);
	assert.doesNotMatch(plain.svg, /stroke="#161616"/);
	assert.equal(plain.progress.placeable, sheet.parts.filter(part => !part.dnp).length);

	const hidden = renderSheet(sample, options({ hiddenPrefixes: ['TP', 'H'] }), {});
	assert.match(sheet.svg, /data-id="tp1"/);
	assert.match(sheet.svg, /data-id="h1"/);
	assert.doesNotMatch(hidden.svg, /data-id="tp1"/);
	assert.doesNotMatch(hidden.svg, /data-id="h1"/);
	assert.match(hidden.svg, /data-id="r1"/);
	assert.equal(hidden.progress.placeable, sheet.progress.placeable);
	assert.equal(hidden.parts.find(part => part.id === 'tp1')?.hidden, true);
	assert.equal(hidden.parts.find(part => part.id === 'r1')?.onSheet, true);
	assert.equal(svgForExport(hidden), hidden.svg);
	assert.doesNotMatch(hidden.svg, /class="hot"|data-highlight|data-placed/);

	const topOnly = renderSheet(sample, options({ side: 'top' }), {});
	assert.equal(topOnly.parts.find(part => part.id === 'bot')?.onSheet, false);
	assert.doesNotMatch(topOnly.svg, /data-id="bot"/);
	assert.equal(topOnly.groups.find(item => item.key === byId.get('r1')?.groupKey)?.bottom, 1);
	const filtered = topOnly.parts.filter(part => partMatchesListFilter(part, {
		query: 'does-not-match',
		missingOnly: false,
		dnpOnly: false,
		manualOnly: false,
	}));
	assert.equal(filtered.length, 0);
	assert.deepEqual(placementProgress(topOnly.parts), topOnly.progress);
	assert.ok(topOnly.progress.placeable > placementProgress(filtered).placeable);
}

{
	const sample = board([
		component({ id: 'left', designator: 'R1', layer: 2, x: 30, other: { Value: '10K' }, bbox: { minX: 10, minY: 40, maxX: 50, maxY: 60 } }),
		component({ id: 'right', designator: 'R2', layer: 2, x: 170, other: { Value: '4.7K' }, bbox: { minX: 150, minY: 40, maxX: 190, maxY: 60 } }),
	]);
	const mirrorOn = renderSheet(sample, options({ side: 'bottom', mirrorBottom: true }), {});
	const mirrorOff = renderSheet(sample, options({ side: 'bottom', mirrorBottom: false }), {});
	assert.ok(rectBox(mirrorOn.svg, 'left').x > rectBox(mirrorOn.svg, 'right').x);
	assert.ok(rectBox(mirrorOff.svg, 'left').x < rectBox(mirrorOff.svg, 'right').x);
	assert.match(mirrorOn.svg, /底层（从背面看，已左右翻转）/);
	assert.match(mirrorOff.svg, /底层（未镜像）/);
	assert.equal(textTags(mirrorOn.svg).some(tag => tag.includes('transform')), false);
	assert.doesNotMatch(mirrorOn.svg, /scale\(\s*-1/);

	const turned = renderSheet(sample, options({ side: 'bottom', mirrorBottom: false, rotation: 180 }), {});
	assert.ok(rectBox(turned.svg, 'left').x > rectBox(turned.svg, 'right').x);
	assert.equal(textTags(turned.svg).some(tag => tag.includes('transform')), false);
	assert.match(turned.svg, /旋转 180°/);

	const pose: ViewPose = { mirrorX: true, rotation: 90 };
	const comps = sample.components.map(item => ({ ...item, layer: 2 }));
	const posedBoard = board(comps);
	const before = contentBounds(posedBoard.paths, posedBoard.components);
	assert.ok(before);
	const posedPaths = posedBoard.paths.map(path => path.map(point => posePoint(point, before, pose)));
	const posedComps = posedBoard.components.map(item => poseComponent(item, before, pose));
	const after = contentBounds(posedPaths, posedComps);
	assert.ok(after);
	const left = posedComps.find(item => item.id === 'left');
	assert.ok(left);
	const p1 = projectBoardPoint(left.bbox.minX, left.bbox.maxY, after);
	const p2 = projectBoardPoint(left.bbox.maxX, left.bbox.minY, after);
	const drawn = renderSheet(posedBoard, options({ side: 'bottom', mirrorBottom: true, rotation: 90 }), {});
	const rect = rectBox(drawn.svg, 'left');
	near(rect.x, Math.min(p1.x, p2.x), 0.02);
	near(rect.y, Math.min(p1.y, p2.y), 0.02);
	assert.match(drawn.svg, new RegExp(`translate\\(0 ${FIRST_PANEL_OFFSET}\\)`));
	near(rect.w, Math.abs(p2.x - p1.x), 0.02);
	near(rect.h, Math.abs(p2.y - p1.y), 0.02);
	const text = drawn.svg.match(/<g data-id="left"[\s\S]*?<text x="([^"]+)"/);
	assert.ok(text);
	near(Number(text[1]), rect.x + rect.w / 2, 0.6);
}

{
	const camera = { scale: 1, x: 0, y: 0 };
	const zoomed = zoomAt(camera, 80, 40, 2);
	assert.equal(zoomed.scale, 2);
	assert.deepEqual(worldAt(zoomed, 80, 40), worldAt(camera, 80, 40));
	assert.notDeepEqual(worldAt(zoomed, 0, 0), worldAt(camera, 0, 0));
	const centered = zoomAroundCenter({ scale: 1, x: 0, y: 0 }, { w: 200, h: 100 }, 2);
	assert.deepEqual(worldAt(centered, 100, 50), worldAt({ scale: 1, x: 0, y: 0 }, 100, 50));

	const start = { scale: 2, x: 10, y: 20 };
	const moved = panBy(start, 15, -5);
	assert.equal(moved.scale, 2);
	assert.deepEqual(worldAt(moved, 55, 45), worldAt(start, 40, 50));
	assert.equal(classifyPointer({ button: 0, distance: 4, targetIsPart: true }), 'select');
	assert.equal(classifyPointer({ button: 0, distance: Math.hypot(3, 3), targetIsPart: true }), 'pan');
	assert.equal(classifyPointer({ button: 0, distance: Math.hypot(2, 2), targetIsPart: true }), 'select');
	assert.equal(classifyPointer({ button: 1, distance: 0, targetIsPart: true }), 'ignore');
	assert.equal(classifyPointer({ button: 1, distance: 8, targetIsPart: true }), 'pan');
	assert.equal(classifyPointer({ button: 0, distance: 0, targetIsPart: false }), 'clear');
	assert.equal(classifyPointer({ button: 2, distance: 30, targetIsPart: true }), 'ignore');
	assert.throws(() => classifyPointer({ button: 0, distance: Number.NaN, targetIsPart: true }), /拖动距离无效/);

	const fitted = fitCamera({ w: 200, h: 100 }, { w: 400, h: 200 }, 0);
	const anchor = captureAnchor(fitted, { w: 200, h: 100 }, { w: 400, h: 200 });
	const roundTrip = cameraFromAnchor(anchor, { w: 200, h: 100 }, { w: 400, h: 200 });
	near(roundTrip.scale, fitted.scale);
	near(roundTrip.x, fitted.x);
	near(roundTrip.y, fitted.y);
	const grown = cameraFromAnchor(anchor, { w: 200, h: 100 }, { w: 800, h: 200 });
	const center = worldAt(grown, 100, 50);
	near(center.x / 800, anchor.u);
	near(center.y / 200, anchor.v);

	const full = identityCamera({ w: 300, h: 200 }, { w: 100, h: 80 });
	assert.equal(full.scale, 1);
	assert.equal(classifyPointer({ button: 0, distance: 0, targetIsPart: true }), 'select');
	const kept = retainSelection(
		{ selectedId: 'r1', highlightKey: 'R|1e4|' },
		{ ids: ['r1', 'c1'], groupKeys: ['R|1e4|'] },
	);
	assert.deepEqual(kept, { selectedId: 'r1', highlightKey: 'R|1e4|' });
	const dropped = retainSelection(kept, { ids: ['c1'], groupKeys: ['C|1e-7|'] });
	assert.deepEqual(dropped, { selectedId: '', highlightKey: null });
}

console.log('view checks passed');
