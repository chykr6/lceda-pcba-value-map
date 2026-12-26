import type { LabelSource } from './label';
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
assert.equal(isElectrical('2N7002,215'), false);
assert.equal(isElectrical('2n7002'), false);
assert.equal(isElectrical('0603WAF1000T5E'), false);
assert.equal(isElectrical('32MHz'), false);
assert.equal(isElectrical('100'), false);

function source(designator: string, other: Record<string, string>, name = '', mpn = ''): LabelSource {
	return { designator, name, mpn, supplierId: '', footprint: '', other };
}

/** 电压可以来自同一行、独立字段或描述。关闭额定参数都应只剩主值。 */
for (const [part, plain, rated] of [
	[source('R1', { Value: '10kΩ', Description: '阻值:10kΩ;精度:±5%;功率:100mW;工作电压:75V;' }), '10K', '10K 75V'],
	[source('R2', { Value: '1K 75V ±1%' }), '1K', '1K 75V'],
	[source('R3', { 'Value': '0Ω', 'Marking': '0Ω / 0402', 'Voltage-Supply(Max)': '50V' }), '0R', '0R 50V'],
	[source('RN1', { 'Resistance': '150Ω', 'Power(Watts)': '62.5mW' }), '150Ω', '150Ω 62.5mW'],
	[source('C1', { Value: '4.7 µF / 25V', Marking: '4.7uF / 25V' }), '4.7uF', '4.7uF 25V'],
	[source('C2', {}, '100nF ±10% 50V'), '100nF', '100nF 50V'],
	[source('C3', { '容值': '22μF', 'Voltage Rating': '10V' }), '22uF', '22uF 10V'],
	[source('C4', { 'Value': '10uF16V', 'Voltage Rating': '16V' }), '10uF', '10uF 16V'],
	[source('C5', { Value: '100NF 25V' }), '100nF', '100nF 25V'],
	[source('L1', { Value: '3.3uH 2.6A' }), '3.3uH', '3.3uH 2.6A'],
	[source('L2', { 'Value': '10uH', 'Current Rating': '450mA' }), '10uH', '10uH 450mA'],
] as const) {
	assert.equal(buildLabel(part, 'production', false, false).text, plain);
	assert.equal(buildLabel(part, 'production', true, false).text, rated);
}

const connector = source('J1', { Marking: 'PH2.0 / 3P' }, 'Connector', 'WAFER-PH2.0-3PWB');
assert.equal(buildLabel(connector, 'production', false, false).text, 'PH2.0 / 3P');
assert.equal(buildLabel(connector, 'mpn', false, false).text, 'WAFER-PH2.0-3PWB');
assert.equal(buildLabel(source('U1', { Marking: '-' }, 'IC', 'CH584F'), 'production', false, false).text, 'CH584F');
assert.equal(buildLabel(source('X1', { Value: '32MHz' }, '', 'XL7EL89CKI-111YLC-32M'), 'production', false, false).text, '32MHz');
assert.equal(buildLabel({ ...source('TP1', {}), footprint: 'Test-Point-1.0mm_2' }, 'production', false, false).text, 'TP1');
assert.equal(buildLabel(source('C1', { Value: '47uF 35V' }), 'value', false, false).text, '47uF 35V');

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
assert.equal(detectDnp(true, '10K', { DNP: 'no', Fitted: 'yes' }), false);
assert.equal(detectDnp(true, '10K', { DNP: 'yes' }), true);
assert.equal(detectDnp(true, '10K', { DNI: 'true' }), true);
assert.equal(detectDnp(true, '10K', { Fitted: 'no' }), true);
assert.equal(detectDnp(true, '10K', { Populate: '0' }), true);
assert.equal(detectDnp(true, '10K', { 安装方式: 'N/A', Datasheet: 'N/A', Pin: 'NC' }), false);
assert.equal(detectDnp(true, '10K', { Value: 'NC' }), true);
assert.equal(detectDnp(true, '10K', { 备注: '不贴' }), true);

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
}, {});
assert.match(sheet.svg, /10K/);
assert.match(sheet.svg, /GD32F305RBT6/);
assert.match(sheet.svg, /LED0805/);
assert.equal(sheet.summary.dnp, 1);
assert.equal(sheet.summary.shown, 3);
assert.equal(sheet.parts.map(part => part.designator).join(','), 'LED1,R1,U1');

console.log('label and render checks passed');
