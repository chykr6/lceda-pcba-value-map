import type { BoardModel } from './model';
import assert from 'node:assert/strict';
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
			footprintUuid: '',
			footprintLibraryUuid: '',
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
			footprintUuid: '',
			footprintLibraryUuid: '',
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
			footprintUuid: '',
			footprintLibraryUuid: '',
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
	mirrorBottom: true,
	rotation: 0,
	hiddenPrefixes: [],
	pngScale: 2,
	showTitle: false,
	titleVersion: '',
	titleDate: '',
}, {});
assert.match(sheet.svg, /10K/);
assert.match(sheet.svg, /GD32F305RBT6/);
assert.match(sheet.svg, /LED0805/);
assert.equal(sheet.summary.dnp, 1);
assert.equal(sheet.summary.shown, 3);
assert.equal(sheet.parts.map(part => part.designator).join(','), 'LED1,R1,U1');

console.log('label and render checks passed');
