import type { GroupSource } from './group';
import assert from 'node:assert/strict';
import { partMatchesListFilter } from './filter';
import {
	buildValueGroups,
	componentIdentity,
	groupCheckVisual,
	highlightTargets,
	isManual,
	placementProgress,
	progressLabel,
} from './group';
import { parsePlacedIds } from './storage';

function src(partial: Partial<GroupSource> & Pick<GroupSource, 'id'>): GroupSource {
	return {
		designator: 'R1',
		name: '',
		mpn: '',
		other: {},
		...partial,
	};
}

function keyOf(partial: Partial<GroupSource> & Pick<GroupSource, 'id'>): string {
	return componentIdentity(src(partial)).key;
}

assert.equal(isManual({}), false);
assert.equal(isManual({ labelRotation: 0 }), true);
assert.equal(isManual({ labelRotation: 90 }), true);

/** 图上同为 0R 或 100nF，已识别的额定规格仍限制批量操作范围。 */
{
	const a = componentIdentity(src({ id: 'a', other: { 'Value': '0Ω', 'Voltage-Supply(Max)': '75V', 'Power(Watts)': '100mW' } }));
	const b = componentIdentity(src({ id: 'b', other: { Value: '0R 75V 100mW' } }));
	const c = componentIdentity(src({ id: 'c', other: { 阻值: '0Ω', 电压: '75V', 功率: '62.5mW' } }));
	assert.equal(a.label, '0R 75V 100mW');
	assert.equal(a.key, b.key);
	assert.notEqual(a.key, c.key);
	const x = keyOf({ id: 'x', designator: 'C1', other: { 'Value': '100nF', 'Voltage Rating': '50V' } });
	const y = keyOf({ id: 'y', designator: 'C2', other: { Capacitance: '100nF / 25V' } });
	assert.notEqual(x, y);
	assert.equal(x, keyOf({ id: 'z', designator: 'C3', other: { Value: '0.1μF / 50V' } }));
}

/** 阻容写法不同、容差不同，规范化后仍是同一组。 */
{
	const forms = ['10kΩ', '10K', '10k', '10000Ω', '10000ohm', '10.0K'];
	const keys = forms.map((value, index) => keyOf({ id: `r${index}`, other: { Value: value } }));
	for (const key of keys)
		assert.equal(key, keys[0]);
	assert.equal(componentIdentity(src({ id: 'a', other: { Value: '10kΩ ±1%' } })).key, keys[0]);
	assert.equal(componentIdentity(src({ id: 'b', other: { Value: '4K7' } })).key, keyOf({ id: 'c', other: { Value: '4.7kΩ' } }));
	assert.equal(componentIdentity(src({ id: 'z', other: { Value: '0Ω' } })).key, keyOf({ id: 'z2', other: { Value: '0R' } }));
	assert.equal(componentIdentity(src({ id: 'm', other: { Value: '10MΩ' } })).key, keyOf({ id: 'm2', other: { Value: '10M' } }));
}

{
	const a = componentIdentity(src({ id: 'c1', designator: 'C1', other: { Value: '100nF' } }));
	const b = componentIdentity(src({ id: 'c2', designator: 'C2', other: { Value: '0.1uF' } }));
	const c = componentIdentity(src({ id: 'c3', designator: 'C3', other: { Value: '0.1µF' } }));
	assert.equal(a.key, b.key);
	assert.equal(b.key, c.key);
	assert.equal(a.label, '100nF');
	const plain = componentIdentity(src({ id: 'c4', designator: 'C4', other: { Value: '10uF' } }));
	const rated = componentIdentity(src({ id: 'c5', designator: 'C5', name: '10uF 16V', other: { Value: '10uF' } }));
	assert.notEqual(plain.key, rated.key);
	assert.match(rated.label, /16V/);
	assert.equal(plain.label, '10uF');
}

{
	const a = componentIdentity(src({ id: 'l1', designator: 'L1', other: { Value: '10uH' } }));
	const b = componentIdentity(src({ id: 'l2', designator: 'L2', other: { Value: '10µH' } }));
	const c = componentIdentity(src({ id: 'l3', designator: 'L3', other: { Value: '10UH' } }));
	assert.equal(a.key, b.key);
	assert.equal(b.key, c.key);
	assert.equal(a.label, '10uH');
	assert.equal(
		componentIdentity(src({ id: 'l4', designator: 'L4', other: { Value: '10m' } })).key,
		keyOf({ id: 'l5', designator: 'L5', other: { Value: '10mH' } }),
	);
}

/** 位号类别不同，即使电学值一样也不进同一批量组。 */
{
	const resistor = keyOf({ id: 'r', designator: 'R1', other: { Value: '10kΩ' } });
	const asCap = keyOf({ id: 'c', designator: 'C1', other: { Value: '10kΩ' } });
	assert.notEqual(resistor, asCap);
	assert.match(componentIdentity(src({ id: 'c', designator: 'C1', other: { Value: '10kΩ' } })).label, /C类位号/);
}

/** 缺值、占位符和泛称不能并成一个可批量贴装的组。封装不参与分组。 */
{
	const missingA = componentIdentity(src({ id: 'a', designator: 'R3', name: '电阻' }));
	const missingB = componentIdentity(src({ id: 'b', designator: 'R4', name: '电阻' }));
	assert.notEqual(missingA.key, missingB.key);
	assert.equal(missingA.batchable, false);
	assert.equal(missingB.batchable, false);
	assert.equal(missingA.kind, 'missing');

	const dnpA = componentIdentity(src({ id: 'd1', designator: 'U1', name: 'IC', other: { Value: 'DNP' } }));
	const dnpB = componentIdentity(src({ id: 'd2', designator: 'U2', name: 'IC', other: { Value: 'NC' } }));
	assert.notEqual(dnpA.key, dnpB.key);
	assert.equal(dnpA.batchable, false);

	const ledA = componentIdentity(src({ id: 'led1', designator: 'LED1', name: 'LED' }));
	const ledB = componentIdentity(src({ id: 'led2', designator: 'LED2', name: 'LED' }));
	assert.notEqual(ledA.key, ledB.key);

	const sameName = componentIdentity(src({ id: 'n1', designator: 'LED1', name: 'LED0805' }));
	const sameNameOtherCase = componentIdentity(src({ id: 'n2', designator: 'LED2', name: 'led0805' }));
	assert.equal(sameName.key, sameNameOtherCase.key);
	assert.equal(sameName.batchable, true);

	const mpnA = componentIdentity(src({ id: 'u1', designator: 'U1', name: 'IC', mpn: 'GD32F305RBT6' }));
	const mpnB = componentIdentity(src({ id: 'u2', designator: 'U2', name: 'IC', mpn: 'GD32F305RBT6' }));
	const mpnC = componentIdentity(src({ id: 'u3', designator: 'U3', name: 'IC', mpn: 'STM32F103C8T6' }));
	assert.equal(mpnA.key, mpnB.key);
	assert.notEqual(mpnA.key, mpnC.key);
	assert.equal(componentIdentity(src({ id: 'mcu', designator: 'U9', name: 'GD32F305RBT6' })).kind, 'part');
}

/** 名称里的备注不能盖过已经解析出的元件值。 */
{
	const untouched = componentIdentity(src({ id: 'r1', other: { Value: '10kΩ' } }));
	const renamed = componentIdentity(src({ id: 'r1', name: 'HELLO', other: { Value: '10kΩ' } }));
	assert.equal(untouched.key, renamed.key);
	assert.match(renamed.key, /^R\|/);
}

{
	const progress = placementProgress([
		{ dnp: false, placed: true },
		{ dnp: false, placed: false },
		{ dnp: true, placed: true },
	]);
	assert.equal(progress.placeable, 2);
	assert.equal(progress.placed, 1);
	assert.equal(progress.state, 'partial');
	assert.equal(progressLabel(progress), '部分完成 1/2');
	assert.deepEqual(groupCheckVisual(2, 2), { checked: true, indeterminate: false, state: 'done' });
	assert.deepEqual(groupCheckVisual(2, 0), { checked: false, indeterminate: false, state: 'open' });
	assert.deepEqual(groupCheckVisual(0, 0), { checked: false, indeterminate: false, state: 'none' });
	assert.equal(placementProgress([{ dnp: true, placed: false }]).state, 'none');
	assert.equal(progressLabel(placementProgress([{ dnp: false, placed: true }])), '全部完成 1/1');
}

{
	const tenK = componentIdentity(src({ id: 'r1', designator: 'R1', other: { Value: '10K' } }));
	const groups = buildValueGroups([
		{
			id: 'r2',
			designator: 'R2',
			layer: 2,
			dnp: false,
			placed: false,
			groupKey: tenK.key,
			groupLabel: tenK.label,
			batchable: true,
		},
		{
			id: 'r1',
			designator: 'R1',
			layer: 1,
			dnp: false,
			placed: true,
			groupKey: tenK.key,
			groupLabel: tenK.label,
			batchable: true,
		},
		{
			id: 'x',
			designator: 'R9',
			layer: 1,
			dnp: false,
			placed: false,
			groupKey: 'missing:x',
			groupLabel: 'R9',
			batchable: false,
		},
	]);
	assert.equal(groups[0]?.batchable, true);
	assert.equal(groups[0]?.total, 2);
	assert.equal(groups[0]?.top, 1);
	assert.equal(groups[0]?.bottom, 1);
	assert.deepEqual(groups[0]?.ids, ['r1', 'r2']);
	assert.equal(groups[1]?.batchable, false);
	assert.equal(groups[0]?.label, '10K');
}

{
	const parts = [
		{ id: 'top', groupKey: 'R|1e4|', onSheet: true },
		{ id: 'bot', groupKey: 'R|1e4|', onSheet: false },
		{ id: 'hid', groupKey: 'R|1e4|', onSheet: false },
		{ id: 'other', groupKey: 'C|1e-7|', onSheet: true },
	];
	assert.deepEqual(highlightTargets(parts, 'R|1e4|'), ['top']);
	assert.deepEqual(highlightTargets(parts, null), []);
	assert.deepEqual(highlightTargets(parts.map(part => ({ ...part, onSheet: part.id !== 'hid' })), 'R|1e4|'), ['top', 'bot']);
}

{
	const parts = [
		{ designator: 'R1', text: '10K', groupLabel: '10K', missing: false, dnp: false, manual: false, placed: false },
		{ designator: 'C1', text: '100nF', groupLabel: '100nF', missing: true, dnp: false, manual: true, placed: false },
		{ designator: 'D1', text: 'DNP', groupLabel: 'D1', missing: false, dnp: true, manual: false, placed: true },
	];
	const all = placementProgress(parts);
	const listed = parts.filter(part => partMatchesListFilter(part, {
		query: '',
		missingOnly: true,
		dnpOnly: false,
		manualOnly: true,
	}));
	assert.deepEqual(listed.map(part => part.designator), ['C1']);
	assert.deepEqual(placementProgress(parts), all);
	assert.equal(partMatchesListFilter(parts[0]!, { query: '10k', missingOnly: false, dnpOnly: false, manualOnly: false }), true);
	assert.equal(partMatchesListFilter(parts[0]!, { query: '', missingOnly: false, dnpOnly: true, manualOnly: false }), false);
}

{
	const empty = parsePlacedIds(undefined);
	const ids = parsePlacedIds(['r1', 'c1']);
	assert.deepEqual(empty, []);
	assert.deepEqual(ids, ['r1', 'c1']);
	assert.throws(() => parsePlacedIds({ r1: true }), /字符串数组/);
	assert.throws(() => parsePlacedIds(['r1', 'r1']), /重复/);
	assert.throws(() => parsePlacedIds(['']), /非空字符串/);
}

console.log('group checks passed');
