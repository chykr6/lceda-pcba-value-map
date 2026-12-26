import type { BoardModel, ComponentModel } from './model';
import assert from 'node:assert/strict';
import { labelCenter, labelFrame, layoutLabel, leaderEndpoints } from './label-layout';
import { pngPixelSize } from './png';
import { parseClientRequest, parseStoredPreferences, preferencesFromOptions } from './protocol';
import { defaultOptions, renderSheet } from './render';

function part(designator: string, x: number, y: number, w: number, h: number, value: string): ComponentModel {
	return {
		designator,
		id: designator,
		name: value,
		mpn: '',
		footprint: '',
		footprintUuid: '',
		footprintLibraryUuid: '',
		supplierId: '',
		other: { Value: value },
		x,
		y,
		bbox: { minX: x - w / 2, minY: y - h / 2, maxX: x + w / 2, maxY: y + h / 2 },
		layer: 1,
		dnp: false,
	};
}

const defaults = defaultOptions();
const board: BoardModel = {
	name: 'BoardName',
	key: 'key',
	paths: [[{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }, { x: 0, y: 0 }]],
	components: [
		part('R1', 1000, 500, 36, 96, '23.7kΩ 75V'),
		part('R2', 1060, 500, 36, 96, '124kΩ 75V'),
		part('C1', 1120, 500, 36, 96, '100nF 50V'),
		part('RN1', 1800, 1000, 98, 125, '150Ω'),
		part('U1', 1300, 500, 96, 137, 'SN74AHCT1G125DBVR(UMW)'),
		{ ...part('TP1', 1100, 780, 36, 36, ''), footprint: 'Test-Point-1.0mm_2', dnp: true },
		{ ...part('R3', 1240, 740, 96, 36, '0Ω'), dnp: true },
	],
};

const mono = renderSheet(board, defaults, {});
const color = renderSheet(board, { ...defaults, color: true }, {});
const both = renderSheet(board, { ...defaults, side: 'both' }, {});
assert.equal(defaults.color, false);
assert.equal(defaults.showTitle, false);
assert.equal(defaults.showNote, false);
assert.equal(defaults.appendRating, false);
assert.deepEqual(mono.summary, { shown: 6, dnp: 1, missing: 0, top: 7, bottom: 0 });
assert.equal(mono.progress.placeable, 5);
assert.match(mono.svg, /width="210mm" height="297mm"/);
assert.match(both.svg, /width="210mm" height="594mm"/);
assert.equal(both.pages.length, 2);
assert.deepEqual(pngPixelSize(mono.width, mono.height, 2), { width: 3360, height: 4752 });
assert.equal(mono.width * 297, mono.height * 210);
assert.equal(mono.pages[0]!.width * 277, mono.pages[0]!.height * 190);
assert.deepEqual(color.pages, mono.pages);
assert.deepEqual(color.parts, mono.parts);
assert.match(color.svg, /#a43116/);
assert.match(color.svg, /#0a509d/);
assert.doesNotMatch(mono.svg, /75V|50V|BoardName|TP1|Test-Point|贴片元件值图|图中|本页|缺值/);
for (const svg of [mono.svg, mono.pages[0]!.svg]) {
	for (const [, hex] of svg.matchAll(/(?:fill|stroke)="#([0-9a-f]+)"/gi)) {
		const channels = hex.length === 3 ? hex.split('') : hex.match(/../g)!;
		assert.equal(new Set(channels).size, 1, `打印版不应使用彩色 ${hex}`);
	}
	const visible = Array.from(svg.matchAll(/<text [^>]*>(.*?)<\/text>/g), match => match[1].replace(/<[^>]*>/g, ''));
	assert.deepEqual(visible.sort(), ['23.7K', '124K', '100nF', '150Ω', 'SN74AHCT1G125DBVR(UMW)', 'U1'].sort());
	assert.equal(svg.match(/rotate\(90 /g)?.length, 3);
	assert.equal(svg.match(/<line /g)?.length, 1);
	assert.match(svg, /<g data-id="R3"[\s\S]*?<path [^>]*stroke="#161616"/);
}

const tall = { x: 0, y: 0, w: 14, h: 36 };
const rotated = layoutLabel('4.7uF', tall, null, 11, null);
assert.equal(rotated.rotation, 90);
assert.equal(rotated.lines.length, 1);
assert.equal(rotated.external, false);
assert.ok(rotated.width <= tall.w && rotated.height <= tall.h);
assert.equal(layoutLabel('4.7uF', tall, 0, 11, null).rotation, 0);
assert.equal(layoutLabel('a\nb\nc\nd\ne', tall, null, 11, null).lines.length, 5);

// 小封装左右各有邻居，外标应优先利用上下空位，引线不穿过文字。
const external = layoutLabel('MODEL-12345678901234567890', tall, null, 11, null);
const center = labelCenter(external, tall, [tall, { ...tall, x: -20 }, { ...tall, x: 20 }], []);
const area = labelFrame(external, center);
assert.ok(area.y + area.h < tall.y || area.y > tall.y + tall.h);
const { start, end } = leaderEndpoints(tall, area);
assert.equal(start.x, end.x);
assert.ok(start.y === 0 || start.y === tall.h);
assert.ok(end.y === area.y || end.y === area.y + area.h);

const { color: _old, ...legacy } = preferencesFromOptions(defaults);
assert.equal(parseStoredPreferences(legacy)?.color, false);
assert.equal(parseStoredPreferences({ ...legacy, color: true })?.color, true);
assert.throws(() => parseClientRequest({ op: 'setOptions', sessionGeneration: 1, options: { color: 'yes' } }), /color/);

console.log('print layout checks passed');
