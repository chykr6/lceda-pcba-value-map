import type { BoardModel, ComponentModel, RenderOptions } from './model';
import type { ViewPose } from './view-transform';
import assert from 'node:assert/strict';
import { batchChanges, describeBatch, footprintIdentity } from './batch';
import { nudgeOffset, offsetToScreen } from './label-adjust';
import { pngPixelSize, pngWithIHDR, readPngSize } from './png';
import { composeA4Document, drawingFrameMm, fitContain } from './print';
import { parseOverrides, parseStoredBoardMeta, parseStoredPreferences } from './protocol';
import { manualLabelShift, renderSheet } from './render';
import { poseVector, unposeVector } from './view-transform';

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
		appendRating: false,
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
	const x = partial.x ?? 80;
	const y = partial.y ?? 60;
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
		other: { Value: '10kΩ' },
		bbox: { minX: x - 30, minY: y - 15, maxX: x + 30, maxY: y + 15 },
		...partial,
	};
}

function board(components: ComponentModel[], name = 'BOARD'): BoardModel {
	return {
		name,
		key: 'board',
		paths: [[
			{ x: 0, y: 0 },
			{ x: 400, y: 0 },
			{ x: 400, y: 220 },
			{ x: 0, y: 220 },
			{ x: 0, y: 0 },
		]],
		components,
	};
}

function labelPoint(svg: string, id: string): { x: number; y: number } {
	const block = svg.match(new RegExp(`<g data-id="${id}"[\\s\\S]*?</g>`));
	assert.ok(block, `找不到元件 ${id}`);
	const text = block[0].match(/<text x="([^"]+)" y="([^"]+)"/);
	assert.ok(text, `元件 ${id} 没有标签`);
	return { x: Number(text[1]), y: Number(text[2]) };
}

function partGroup(svg: string, id: string): string {
	const block = svg.match(new RegExp(`<g data-id="${id}"[\\s\\S]*?</g>`));
	assert.ok(block, `找不到元件 ${id}`);
	return block[0];
}

const poses: ViewPose[] = [
	{ mirrorX: false, rotation: 0 },
	{ mirrorX: false, rotation: 90 },
	{ mirrorX: false, rotation: 180 },
	{ mirrorX: false, rotation: 270 },
	{ mirrorX: true, rotation: 0 },
	{ mirrorX: true, rotation: 90 },
	{ mirrorX: true, rotation: 180 },
	{ mirrorX: true, rotation: 270 },
];

assert.deepEqual(batchChanges({ changeText: false, text: '', changeDnp: true, dnp: true }), { dnp: true });
assert.deepEqual(batchChanges({ changeText: true, text: 'NEW', changeDnp: false, dnp: false }), { text: 'NEW' });
assert.deepEqual(batchChanges({ changeText: true, text: '', changeDnp: false, dnp: false }), { text: '' });
assert.deepEqual(batchChanges({ changeText: false, text: 'UNUSED', changeDnp: false, dnp: true }), {});

for (const pose of poses) {
	const sample = { x: 12, y: -7 };
	const round = unposeVector(poseVector(sample, pose), pose);
	near(round.x, sample.x);
	near(round.y, sample.y);
	const checks: Array<['left' | 'right' | 'up' | 'down', number, number]> = [
		['right', 60, 0],
		['left', -60, 0],
		['up', 0, -60],
		['down', 0, 60],
	];
	for (const [direction, x, y] of checks) {
		const stored = nudgeOffset({ x: 0, y: 0 }, direction, pose, 20);
		const screen = offsetToScreen(stored, pose, 3);
		near(screen.x, x);
		near(screen.y, y);
	}
}

{
	const named = footprintIdentity({ id: 'a', footprint: '0603', footprintUuid: 'fp-1', footprintLibraryUuid: 'lib' });
	const same = footprintIdentity({ id: 'b', footprint: '别名', footprintUuid: 'fp-1', footprintLibraryUuid: 'lib' });
	const other = footprintIdentity({ id: 'c', footprint: '0603', footprintUuid: 'fp-2', footprintLibraryUuid: 'lib' });
	const looseA = footprintIdentity({ id: 'd', footprint: '0603' });
	const looseB = footprintIdentity({ id: 'e', footprint: '0603' });
	assert.equal(named.key, same.key);
	assert.equal(named.batchable, true);
	assert.notEqual(named.key, other.key);
	assert.notEqual(looseA.key, looseB.key);
	assert.equal(looseA.batchable, false);
	assert.match(looseA.label, /不按名称合并/);
}

{
	const parts = [
		{ id: 'r1', layer: 1, hidden: false, groupKey: 'R|1e4|', batchable: true, footprintKey: 'fp:lib:u1', footprintBatchable: true },
		{ id: 'r2', layer: 2, hidden: false, groupKey: 'R|1e4|', batchable: true, footprintKey: 'fp:lib:u1', footprintBatchable: true },
		{ id: 'tp', layer: 1, hidden: true, groupKey: 'R|1e4|', batchable: true, footprintKey: 'fp:lib:u1', footprintBatchable: true },
		{ id: 'c1', layer: 1, hidden: false, groupKey: 'C|1e-7|', batchable: true, footprintKey: 'fp:lib:u2', footprintBatchable: true },
	];
	const current = describeBatch(parts, { by: 'value', key: 'R|1e4|', scope: 'current-side', includeHidden: false, side: 'top' });
	assert.deepEqual(current.ids, ['r1']);
	assert.equal(current.top, 1);
	assert.equal(current.bottom, 0);
	assert.equal(current.otherSide, 1);
	assert.equal(current.hiddenSkipped, 1);
	assert.match(current.summary, /同值 · 当前面（顶层） · 不含隐藏器件 · 列表筛选不参与/);
	assert.match(current.summary, /另有 1 颗在其他面/);
	assert.match(current.summary, /另有 1 颗已隐藏/);
	const whole = describeBatch(parts, { by: 'value', key: 'R|1e4|', scope: 'board', includeHidden: true, side: 'top' });
	assert.deepEqual(whole.ids, ['r1', 'r2', 'tp']);
	assert.equal(whole.otherSide, 0);
	assert.equal(whole.hiddenSkipped, 0);
	assert.match(whole.summary, /全板 · 包含隐藏器件/);
	assert.equal(whole.top, 2);
	assert.equal(whole.bottom, 1);
}

{
	const sample = board([
		component({ id: 'r1', designator: 'R1' }),
		component({ id: 'r2', designator: 'R2', x: 260, other: { Value: '10kΩ' } }),
	]);
	const plain = renderSheet(sample, options(), {});
	const moved = renderSheet(sample, options(), { r1: { offsetX: 40, offsetY: -15 } });
	const pose = { mirrorX: false, rotation: 0 as const };
	const delta = manualLabelShift(sample.paths, sample.components, pose, { x: 40, y: -15 });
	const before = labelPoint(plain.svg, 'r1');
	const after = labelPoint(moved.svg, 'r1');
	near(after.x - before.x, delta.x, 0.05);
	near(after.y - before.y, delta.y, 0.05);
	assert.ok(Math.abs(delta.x - 40) > 1, '偏移必须按图纸比例换算，不能把 mil 当成预览像素');
	assert.equal(partGroup(moved.svg, 'r1'), partGroup(moved.pages[0]!.svg, 'r1'));
	assert.doesNotMatch(moved.svg, /class="hot"|data-highlight/);
	assert.equal(moved.parts.find(part => part.id === 'r1')?.groupKey, plain.parts.find(part => part.id === 'r1')?.groupKey);

	const crowded = board([
		component({ id: 'a', designator: 'R1', x: 100, bbox: { minX: 90, minY: 50, maxX: 110, maxY: 70 } }),
		component({ id: 'b', designator: 'R2', x: 130, bbox: { minX: 120, minY: 50, maxX: 140, maxY: 70 } }),
	]);
	const text = { text: 'LONG-LABEL-VALUE' };
	const base = renderSheet(crowded, options(), { a: text, b: text });
	const nudged = renderSheet(crowded, options(), { a: { ...text, offsetX: 30 }, b: text });
	const crowdDelta = manualLabelShift(crowded.paths, crowded.components, pose, { x: 30, y: 0 });
	const basePoint = labelPoint(base.svg, 'a');
	const nudgedPoint = labelPoint(nudged.svg, 'a');
	near(nudgedPoint.x - basePoint.x, crowdDelta.x, 0.05);
	near(nudgedPoint.y - basePoint.y, crowdDelta.y, 0.05);
}

{
	const sample = board([
		component({ id: 'left', designator: 'R1', layer: 2, x: 40, bbox: { minX: 20, minY: 40, maxX: 70, maxY: 70 } }),
		component({ id: 'right', designator: 'R2', layer: 2, x: 300, other: { Value: '4.7kΩ' }, bbox: { minX: 280, minY: 40, maxX: 340, maxY: 70 } }),
	]);
	const pose = { mirrorX: true, rotation: 90 as const };
	const plain = renderSheet(sample, options({ side: 'bottom', mirrorBottom: true, rotation: 90 }), {});
	const moved = renderSheet(sample, options({ side: 'bottom', mirrorBottom: true, rotation: 90 }), { left: { offsetX: 25, offsetY: 10 } });
	const delta = manualLabelShift(sample.paths, sample.components, pose, { x: 25, y: 10 });
	const before = labelPoint(plain.svg, 'left');
	const after = labelPoint(moved.svg, 'left');
	near(after.x - before.x, delta.x, 0.05);
	near(after.y - before.y, delta.y, 0.05);
	assert.equal(moved.parts.find(part => part.id === 'left')?.offsetX, 25);
	assert.equal(moved.parts.find(part => part.id === 'left')?.offsetY, 10);
}

{
	const sample = board([component({ id: 'r1', designator: 'R1' })]);
	const plain = renderSheet(sample, options(), {});
	const turned = renderSheet(sample, options(), { r1: { labelRotation: 90 } });
	const before = labelPoint(plain.svg, 'r1');
	const after = labelPoint(turned.svg, 'r1');
	near(after.x, before.x, 0.05);
	near(after.y, before.y, 0.05);
	assert.match(turned.svg, /transform="rotate\(90 /);
	assert.match(renderSheet(sample, options(), { r1: { fontSize: 20 } }).svg, /font-size="20"/);
	assert.equal(turned.parts.find(part => part.id === 'r1')?.manual, true);
	assert.equal(plain.parts.find(part => part.id === 'r1')?.manual, false);
}

{
	const legacy = parseOverrides({ r1: { text: 'OLD', dnp: true } });
	assert.deepEqual(legacy.r1, { text: 'OLD', dnp: true });
	const rich = parseOverrides({
		r1: { text: 'NEW', dnp: false, labelRotation: 90, offsetX: 12, offsetY: -3, fontSize: 16 },
	});
	assert.equal(rich.r1?.offsetX, 12);
	assert.equal(rich.r1?.offsetY, -3);
	assert.equal(rich.r1?.fontSize, 16);
	assert.equal(rich.r1?.labelRotation, 90);
	assert.throws(() => parseOverrides({ r1: { labelRotation: 180 } }), /labelRotation/);
	assert.deepEqual(parseStoredBoardMeta(null), { titleVersion: '', titleDate: '' });
	assert.throws(() => parseStoredBoardMeta({ titleVersion: 'A', titleDate: '2026-13-40' }), /标题栏/);
	assert.equal(parseStoredPreferences(null), null);
	assert.throws(() => parseStoredPreferences({ side: 'top' }), /缺少/);
}

{
	const sample = board([
		component({ id: 'top', designator: 'R1', layer: 1 }),
		component({ id: 'bot', designator: 'R2', layer: 2, x: 240 }),
	], '长板');
	const sheet = renderSheet(sample, options({ side: 'both', showTitle: true, titleVersion: '', titleDate: '' }), {}, new Set(), '2026-12-11');
	assert.equal(sheet.pages.length, 2);
	assert.equal(sheet.resolvedTitleDate, '2026-12-11');
	assert.match(sheet.svg, /板名/);
	assert.match(sheet.svg, /版本/);
	assert.match(sheet.svg, /面别/);
	assert.match(sheet.svg, /2026-12-11/);
	assert.match(sheet.svg, /双面/);
	assert.doesNotMatch(sheet.svg, /v1\.2\.3/);
	assert.equal(partGroup(sheet.svg, 'top'), partGroup(sheet.pages[0]!.svg, 'top'));
	assert.equal(partGroup(sheet.svg, 'bot'), partGroup(sheet.pages[1]!.svg, 'bot'));
	const frame = drawingFrameMm(true);
	for (const page of sheet.pages) {
		const fitted = fitContain(page.width, page.height, frame.w, frame.h);
		assert.ok(fitted.drawW <= frame.w + 1e-6);
		assert.ok(fitted.drawH <= frame.h + 1e-6);
		assert.ok(page.height > 277, '打印用的单页图纸保持完整高度，不在源图里裁成 A4');
	}
	const html = composeA4Document(sheet.pages, { boardName: '长板', version: '', date: sheet.resolvedTitleDate });
	assert.equal(html.match(/class="sheet-page"/g)?.length, 2);
	assert.match(html, /data-side="top"/);
	assert.match(html, /data-side="bottom"/);
	assert.match(html, /板名 长板/);
	assert.match(html, /版本 /);
	assert.match(html, /2026-12-11/);
	assert.match(html, /preserveAspectRatio="xMidYMid meet"/);
	assert.doesNotMatch(html, /class="hot"|data-highlight|toolbar/);
	const bare = composeA4Document(sheet.pages, null);
	assert.doesNotMatch(bare, /class="sheet-title"/);
}

{
	const withTitle = drawingFrameMm(true);
	const long = fitContain(1480, 5000, withTitle.w, withTitle.h);
	near(long.drawH, withTitle.h);
	assert.ok(long.drawW < withTitle.w);
	const wide = fitContain(5000, 400, withTitle.w, withTitle.h);
	near(wide.drawW, withTitle.w);
	assert.ok(wide.drawH < withTitle.h);
	const open = drawingFrameMm(false);
	const portrait = fitContain(700, 4200, open.w, open.h);
	near(portrait.drawH, open.h);
	assert.ok(portrait.drawW <= open.w);
	assert.deepEqual(pngPixelSize(1480, 900, 2), { width: 2960, height: 1800 });
	assert.deepEqual(pngPixelSize(1480, 901, 3), { width: 4440, height: 2703 });
	assert.throws(() => pngPixelSize(1480, 900, 4 as 2), /2 或 3/);
	const probe = pngWithIHDR(60, 30);
	assert.deepEqual(readPngSize(probe), { width: 60, height: 30 });
	assert.throws(() => readPngSize(Uint8Array.of(1, 2, 3)), /PNG/);
}

/** 内部绘图区必须包含板外标签。输出保持 A4，原板到标签的相对位移仍按 mil 换算。 */
{
	const sample = board([component({ id: 'r1', designator: 'R1', x: 100, y: 100 })]);
	const plain = renderSheet(sample, options(), {});
	for (const offset of [{ x: 500, y: 0 }, { x: -500, y: 0 }, { x: 0, y: 500 }, { x: 0, y: -500 }]) {
		for (const labelRotation of [0, 90] as const) {
			const moved = renderSheet(sample, options(), { r1: { text: 'WWWW', offsetX: offset.x, offsetY: offset.y, labelRotation, fontSize: 36 } });
			assert.equal(moved.width, plain.width);
			assert.equal(moved.height, plain.height);
			const page = moved.pages[0]!;
			assert.ok(page.width > plain.pages[0]!.width || page.height > plain.pages[0]!.height);
			const label = labelPoint(page.svg, 'r1');
			const halfW = labelRotation === 90 ? 36 * 1.16 / 2 : 4 * 36 / 2;
			const halfH = labelRotation === 90 ? 4 * 36 / 2 : 36 * 1.16 / 2;
			assert.ok(label.x - halfW > 0 && label.x + halfW < page.width, `标签 X ${label.x} 应在页面 ${page.width} 内`);
			assert.ok(label.y - halfH >= 26 && label.y + halfH < page.height, `标签 Y ${label.y} 应在页面 ${page.height} 内且不能盖住面别标题`);
			const rect = partGroup(page.svg, 'r1').match(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/)!;
			const home = { x: Number(rect[1]) + Number(rect[3]) / 2, y: Number(rect[2]) + Number(rect[4]) / 2 };
			const delta = manualLabelShift(sample.paths, sample.components, { mirrorX: false, rotation: 0 }, offset);
			near(label.x - home.x, delta.x, 0.05);
			near(label.y - home.y, delta.y, 0.05);
			const html = composeA4Document(moved.pages, null);
			assert.match(html, new RegExp(`viewBox="0 0 ${page.width} `));
			assert.deepEqual(pngPixelSize(moved.width, moved.height, 3), { width: Math.round(moved.width * 3), height: Math.round(moved.height * 3) });
		}
	}
}

console.log('adjust checks passed');
