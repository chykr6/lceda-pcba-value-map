import type { BoardModel } from './model';

import assert from 'node:assert/strict';
import { fitPathsToBox, fitTransform, orientOutline, preferBody, sampleArc, transformBBox } from './geometry';
import { buildLabel, compactElectrical, detectDnp, isElectrical } from './label';
import { renderSheet } from './render';

assert.equal(compactElectrical('10kΩ'), '10K');
assert.equal(compactElectrical('5.1kΩ ±1%'), '5.1K');
assert.equal(compactElectrical('0Ω'), '0R');
assert.equal(compactElectrical('100Ω'), '100Ω');
assert.equal(compactElectrical('4K7'), '4.7K');
assert.equal(compactElectrical('100nF'), '100nF');
assert.equal(compactElectrical('47uF'), '47uF');
assert.equal(isElectrical('GD32F305RBT6'), false);
assert.equal(isElectrical('10K'), true);
assert.equal(isElectrical('100nF'), true);

const resistor = buildLabel({
	designator: 'R1',
	name: '10kΩ ±1%',
	mpn: '',
	supplierId: 'C12345',
	footprint: 'R0603',
	other: { Value: '10kΩ' },
}, 'production', true, true);
assert.equal(resistor.text, '10K');
assert.equal(resistor.missing, false);

const cap = buildLabel({
	designator: 'C9',
	name: '47uF 35V',
	mpn: '',
	supplierId: '',
	footprint: 'CAP-SMD',
	other: { Value: '47uF' },
}, 'production', true, false);
assert.equal(cap.text, '47uF 35V');

const mcu = buildLabel({
	designator: 'U1',
	name: 'GD32F305RBT6',
	mpn: 'GD32F305RBT6',
	supplierId: 'C123456',
	footprint: 'LQFP-64',
	other: {},
}, 'production', true, false);
assert.equal(mcu.text, 'GD32F305RBT6');

assert.equal(detectDnp(false, 'LED', {}), true);
assert.equal(detectDnp(true, 'LED', { 贴装: '否' }), true);
assert.equal(detectDnp(true, '10K', { Value: '10K' }), false);

const apply = fitTransform([
	{ lx: 0, ly: 0, wx: 1000, wy: 2000 },
	{ lx: 100, ly: 0, wx: 1000, wy: 2100 },
]);
assert.ok(apply);
const turned = transformBBox({ minX: -10, minY: -5, maxX: 110, maxY: 5 }, apply!);
assert.ok(Math.abs(turned.minX - 995) < 0.2);
assert.ok(Math.abs(turned.maxX - 1005) < 0.2);
assert.ok(Math.abs(turned.minY - 1990) < 0.2);
assert.ok(Math.abs(turned.maxY - 2110) < 0.2);

const mirrored = fitTransform([
	{ lx: 0, ly: 0, wx: 50, wy: 10 },
	{ lx: 100, ly: 0, wx: -50, wy: 10 },
]);
assert.ok(mirrored);
const body = transformBBox({ minX: -10, minY: -5, maxX: 110, maxY: 5 }, mirrored!);
assert.ok(Math.abs(body.minX - (-60)) < 0.2, `minX ${body.minX}`);
assert.ok(Math.abs(body.maxX - 60) < 0.2, `maxX ${body.maxX}`);

const pads = { minX: 0, minY: 0, maxX: 40, maxY: 20 };
const bodyBox = { minX: 2, minY: 2, maxX: 38, maxY: 18 };
assert.equal(preferBody(bodyBox, pads), bodyBox);
assert.equal(preferBody({ minX: 200, minY: 200, maxX: 260, maxY: 240 }, pads), pads);

const arc = sampleArc(1, 0, 0, 1, 90);
const end = arc[arc.length - 1];
assert.ok(Math.abs(end.x - 0) < 0.02 && Math.abs(end.y - 1) < 0.02);

// 源多边形单位/朝向乱了，也要拟合进官方 BBox
const fitted = fitPathsToBox(
	[[{ x: 0, y: 100 }, { x: 20, y: 100 }, { x: 20, y: 0 }, { x: 0, y: 0 }]],
	{ minX: 1000, minY: -500, maxX: 1800, maxY: -100 },
);
assert.equal(fitted.length, 1);
const fb = {
	minX: Math.min(...fitted[0].map(p => p.x)),
	maxX: Math.max(...fitted[0].map(p => p.x)),
	minY: Math.min(...fitted[0].map(p => p.y)),
	maxY: Math.max(...fitted[0].map(p => p.y)),
};
assert.ok(Math.abs(fb.minX - 1000) < 0.01);
assert.ok(Math.abs(fb.maxX - 1800) < 0.01);
assert.ok(Math.abs(fb.minY - (-500)) < 0.01);
assert.ok(Math.abs(fb.maxY - (-100)) < 0.01);

const wrapped = orientOutline(
	[[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }]],
	[],
	[{ x: 100, y: 200 }, { x: 300, y: 400 }],
);
assert.ok(wrapped[0].length >= 4);

const board: BoardModel = {
	name: 'DEMO',
	key: 'demo',
	paths: [[
		{ x: 0, y: 0 },
		{ x: 800, y: 0 },
		{ x: 800, y: 500 },
		{ x: 0, y: 500 },
		{ x: 0, y: 0 },
	]],
	components: [
		{
			id: 'r1',
			designator: 'R1',
			name: '10kΩ',
			mpn: '',
			supplierId: '',
			footprint: '0603',
			layer: 1,
			x: 100,
			y: 100,
			dnp: false,
			other: { Value: '10kΩ' },
			bbox: { minX: 80, minY: 90, maxX: 140, maxY: 120 },
		},
		{
			id: 'u1',
			designator: 'U1',
			name: 'GD32F305RBT6',
			mpn: 'GD32F305RBT6',
			supplierId: '',
			footprint: 'LQFP-64',
			layer: 1,
			x: 400,
			y: 250,
			dnp: false,
			other: {},
			bbox: { minX: 300, minY: 180, maxX: 520, maxY: 340 },
		},
		{
			id: 'led1',
			designator: 'LED1',
			name: 'LED0805',
			mpn: '',
			supplierId: '',
			footprint: 'LED0805',
			layer: 1,
			x: 200,
			y: 300,
			dnp: true,
			other: {},
			bbox: { minX: 180, minY: 280, maxX: 240, maxY: 320 },
		},
	],
};

const sheet = renderSheet(board, {
	side: 'top',
	mode: 'production',
	markDnp: true,
	showDesignator: false,
	appendRating: true,
	showNote: false,
	minFont: 11,
}, {});
assert.match(sheet.svg, /10K/);
assert.match(sheet.svg, /GD32F305RBT6/);
assert.match(sheet.svg, /LED0805/);
assert.equal(sheet.summary.dnp, 1);
assert.equal(sheet.summary.shown, 3);
assert.equal(sheet.parts.map(part => part.designator).join(','), 'LED1,R1,U1');

console.log('label and render checks passed');
