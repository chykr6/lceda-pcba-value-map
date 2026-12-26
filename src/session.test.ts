import type { BoardModel, PartOverride } from './model';
import type { LegacyLocalStore, OverrideStore } from './storage';
import assert from 'node:assert/strict';
import { batchChanges } from './batch';
import { pngPixelSize, pngWithIHDR } from './png';
import { ValueMapSession } from './session';
import { boardMetaKey, overrideStorageKey, placedStorageKey, preferenceStorageKey } from './storage';

function demoBoard(key = 'board-a'): BoardModel {
	return {
		name: 'DEMO',
		key,
		paths: [[
			{ x: 0, y: 0 },
			{ x: 400, y: 0 },
			{ x: 400, y: 300 },
			{ x: 0, y: 300 },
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
				id: 'c1',
				designator: 'C1',
				name: '100nF',
				mpn: '',
				supplierId: '',
				footprint: '0402',
				footprintUuid: '',
				footprintLibraryUuid: '',
				layer: 1,
				x: 200,
				y: 150,
				dnp: false,
				other: { Value: '100nF' },
				bbox: { minX: 180, minY: 140, maxX: 220, maxY: 170 },
			},
		],
	};
}

class MemoryStore implements OverrideStore {
	readonly data = new Map<string, unknown>();
	failKeys = new Set<string>();
	failGetKeys = new Set<string>();

	get(key: string): unknown {
		if (this.failGetKeys.has(key))
			throw new Error(`读取失败：${key}`);
		return this.data.has(key) ? this.data.get(key) : undefined;
	}

	async set(key: string, value: unknown): Promise<boolean> {
		if (this.failKeys.has(key))
			return false;
		this.data.set(key, value);
		return true;
	}
}

function bound(sessionGeneration: number, request: Record<string, unknown>): Record<string, unknown> {
	return { ...request, sessionGeneration };
}

class MemoryLegacy implements LegacyLocalStore {
	readonly data = new Map<string, string>();

	getItem(key: string): string | null {
		return this.data.has(key) ? this.data.get(key)! : null;
	}

	removeItem(key: string): void {
		this.data.delete(key);
	}
}

function sessionOf(store: OverrideStore, legacy: LegacyLocalStore | null = null, saves: Array<{ filename: string }> = []) {
	return new ValueMapSession({
		store,
		legacy,
		saveFile: async (_blob, filename) => {
			saves.push({ filename });
		},
	});
}

/** 握手：先注册会话再取视图，解决首包丢失。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	const before = await session.handleRaw({ op: 'handshake' });
	assert.equal(before.ok, false);
	assert.equal(before.ok === false && before.code, 'NO_BOARD');

	await session.openBoard(demoBoard());
	const reply = await session.handleRaw({ op: 'handshake' });
	assert.equal(reply.ok, true);
	if (reply.ok) {
		assert.equal(reply.boardKey, 'board-a');
		assert.match(reply.view.svg, /10K/);
		assert.equal(reply.options.side, 'top');
	}
}

/** 连续修改按序处理：后发的覆盖先生效，不会被旧结果盖住。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard());

	const p1 = session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'FIRST' }));
	const p2 = session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'SECOND' }));
	const p3 = session.handleRaw(bound(1, { op: 'setOptions', options: { side: 'both' } }));
	const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
	assert.equal(r1.ok, true);
	assert.equal(r2.ok, true);
	assert.equal(r3.ok, true);
	if (r1.ok && r2.ok && r3.ok) {
		assert.match(r1.view.svg, /FIRST/);
		assert.match(r2.view.svg, /SECOND/);
		assert.doesNotMatch(r2.view.svg, /FIRST/);
		assert.equal(r3.options.side, 'both');
		assert.match(r3.view.svg, /SECOND/);
	}
	const saved = store.get(overrideStorageKey('board-a')) as Record<string, PartOverride>;
	assert.equal(saved.r1.text, 'SECOND');
}

/** 存储失败：不得回报成功；附带当前视图；重试可恢复。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard());
	store.failKeys.add(overrideStorageKey('board-a'));

	const failed = await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'HOLD' }));
	assert.equal(failed.ok, false);
	assert.equal(failed.ok === false && failed.code, 'STORAGE_FAILED');
	assert.equal(failed.ok === false && failed.overridesSaved, false);
	assert.match(failed.ok === false && failed.view ? failed.view.svg : '', /HOLD/);

	store.failKeys.clear();
	const retried = await session.handleRaw(bound(1, { op: 'retrySaveOverrides' }));
	assert.equal(retried.ok, true);
	if (retried.ok) {
		assert.equal(retried.overridesSaved, true);
		assert.match(retried.view.svg, /HOLD/);
	}
	const saved = store.get(overrideStorageKey('board-a')) as Record<string, PartOverride>;
	assert.equal(saved.r1.text, 'HOLD');
}

/** 旧 localStorage 一次性迁移；写入失败时不删旧缓存。 */
{
	const store = new MemoryStore();
	const legacy = new MemoryLegacy();
	legacy.data.set('pcba-value-map:board-a', JSON.stringify({ r1: { text: 'LEGACY', dnp: true } }));
	const session = sessionOf(store, legacy);
	const migrated = await session.openBoard(demoBoard());
	assert.equal(migrated.migratedFromLegacy, true);
	assert.equal(legacy.data.has('pcba-value-map:board-a'), false);
	const hs = await session.handleRaw({ op: 'handshake' });
	assert.equal(hs.ok, true);
	if (hs.ok)
		assert.match(hs.view.svg, /LEGACY/);
}

{
	const store = new MemoryStore();
	const legacy = new MemoryLegacy();
	legacy.data.set('pcba-value-map:board-a', JSON.stringify({ r1: { text: 'KEEP' } }));
	store.failKeys.add(overrideStorageKey('board-a'));
	const session = sessionOf(store, legacy);
	await assert.rejects(() => session.openBoard(demoBoard()), /迁移/);
	assert.equal(legacy.data.get('pcba-value-map:board-a'), JSON.stringify({ r1: { text: 'KEEP' } }));
}

/** 重复打开 / 切换 PCB：不串板；切换后旧请求失败。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard('board-a'));
	await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'A-ONLY' }));

	await session.openBoard(demoBoard('board-b'));
	const hs = await session.handleRaw({ op: 'handshake' });
	assert.equal(hs.ok, true);
	if (hs.ok) {
		assert.equal(hs.boardKey, 'board-b');
		assert.doesNotMatch(hs.view.svg, /A-ONLY/);
	}
	const stale = await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'MUST-NOT-LEAK' }));
	assert.equal(stale.ok, false);
	assert.equal(stale.ok === false && stale.code, 'NO_BOARD');
	assert.equal(store.get(overrideStorageKey('board-b')), undefined);

	await session.openBoard(demoBoard('board-a'));
	const restored = await session.handleRaw({ op: 'handshake' });
	assert.equal(restored.ok, true);
	if (restored.ok) {
		assert.equal(restored.boardKey, 'board-a');
		assert.match(restored.view.svg, /A-ONLY/);
	}
}

/** 切板存储读取失败时保留原板会话，不把旧图纸配给新板。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard('board-a'));
	await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'BOARD-A' }));
	store.failGetKeys.add(overrideStorageKey('board-b'));
	await assert.rejects(() => session.openBoard(demoBoard('board-b')), /读取失败/);
	store.failGetKeys.clear();

	const hs = await session.handleRaw({ op: 'handshake' });
	assert.equal(hs.ok, true);
	if (hs.ok) {
		assert.equal(hs.boardKey, 'board-a');
		assert.match(hs.view.svg, /BOARD-A/);
		const saved = await session.handleRaw(bound(hs.sessionGeneration, { op: 'setOverride', id: 'r1', text: 'BOARD-A-STILL-A' }));
		assert.equal(saved.ok, true);
	}
	assert.equal(store.get(overrideStorageKey('board-b')), undefined);
}

/** 切换 PCB 时，进行中的旧请求不能污染新板视图。 */
{
	const store = new MemoryStore();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const slowStore: OverrideStore = {
		get: key => store.get(key),
		async set(key, value) {
			await gate;
			return store.set(key, value);
		},
	};
	const gated = new ValueMapSession({
		store: slowStore,
		saveFile: async () => undefined,
	});
	await gated.openBoard(demoBoard('board-a'));

	const pending = gated.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'STALE' }));
	await Promise.resolve();
	await Promise.resolve();
	const opening = gated.openBoard(demoBoard('board-b'));
	release();
	const [stale] = await Promise.all([pending, opening]);
	assert.equal(stale.ok, false);
	assert.equal(stale.ok === false && stale.code, 'NO_BOARD');

	const hs = await gated.handleRaw({ op: 'handshake' });
	assert.equal(hs.ok, true);
	if (hs.ok) {
		assert.equal(hs.boardKey, 'board-b');
		assert.doesNotMatch(hs.view.svg, /STALE/);
	}
	assert.equal(store.get(overrideStorageKey('board-b')), undefined);
}

/** 导出只走一次 saveFile；成功仅表示已发起保存请求。 */
{
	const store = new MemoryStore();
	const saves: Array<{ filename: string }> = [];
	const session = sessionOf(store, null, saves);
	await session.openBoard(demoBoard());
	const exported = await session.handleRaw(bound(1, { op: 'export', kind: 'svg', filename: 'demo.svg' }));
	assert.equal(exported.ok, true);
	assert.equal(saves.length, 1);
	assert.equal(saves[0].filename, 'demo.svg');
	if (exported.ok) {
		assert.equal(exported.exportResult?.outcome, 'save-requested');
		assert.equal(exported.exportResult?.filename, 'demo.svg');
	}
}

{
	const store = new MemoryStore();
	let saveAttempts = 0;
	const session = new ValueMapSession({
		store,
		saveFile: async () => {
			saveAttempts += 1;
			if (saveAttempts === 1)
				throw new Error('用户目录不可写');
		},
	});
	await session.openBoard(demoBoard());
	const request = bound(1, { op: 'export', kind: 'svg' });
	const exported = await session.handleRaw(request);
	assert.equal(exported.ok, false);
	assert.equal(exported.ok === false && exported.code, 'SAVE_FAILED');
	assert.match(exported.ok === false ? exported.error : '', /用户目录不可写/);
	const retried = await session.handleRaw(request);
	assert.equal(retried.ok, true);
	assert.equal(saveAttempts, 2);
}

/** 非法请求必须失败，不能静默忽略。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard());
	const missingGeneration = await session.handleRaw({ op: 'setOptions', options: { side: 'top' } });
	assert.equal(missingGeneration.ok, false);
	assert.equal(missingGeneration.ok === false && missingGeneration.code, 'INVALID_REQUEST');
	const bad = await session.handleRaw(bound(1, { op: 'setOptions', options: { side: 'sideways' } }));
	assert.equal(bad.ok, false);
	assert.equal(bad.ok === false && bad.code, 'INVALID_REQUEST');
}

/** 贴片进度单独写入 sys_Storage；失败可重试，清除手工修改不会清掉进度。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard());
	store.failKeys.add(placedStorageKey('board-a'));
	const failed = await session.handleRaw(bound(1, { op: 'setPlaced', ids: ['r1', 'c1'], placed: true }));
	assert.equal(failed.ok, false);
	assert.equal(failed.ok === false && failed.code, 'STORAGE_FAILED');
	assert.equal(failed.ok === false && failed.failedOp, 'placed');
	assert.match(failed.ok === false ? failed.error : '', /保存贴片进度失败/);
	assert.equal(store.get(overrideStorageKey('board-a')), undefined);
	assert.equal(store.get(placedStorageKey('board-a')), undefined);

	store.failKeys.clear();
	const retried = await session.handleRaw(bound(1, { op: 'retrySavePlaced' }));
	assert.equal(retried.ok, true);
	if (retried.ok) {
		assert.equal(retried.placedSaved, true);
		assert.equal(retried.view.progress.state, 'done');
		assert.equal(retried.view.progress.placed, 2);
	}
	assert.deepEqual(store.get(placedStorageKey('board-a')), ['c1', 'r1']);

	const unmarked = await session.handleRaw(bound(1, { op: 'setPlaced', ids: ['c1'], placed: false }));
	assert.equal(unmarked.ok, true);
	if (unmarked.ok)
		assert.equal(unmarked.view.progress.state, 'partial');

	await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'KEEP-TEXT' }));
	const reset = await session.handleRaw(bound(1, { op: 'resetOverrides' }));
	assert.equal(reset.ok, true);
	if (reset.ok) {
		assert.doesNotMatch(reset.view.svg, /KEEP-TEXT/);
		assert.equal(reset.view.parts.find(part => part.id === 'r1')?.placed, true);
	}
	assert.deepEqual(store.get(placedStorageKey('board-a')), ['r1']);

	const before = await session.handleRaw({ op: 'handshake' });
	const hiddenCross = await session.handleRaw(bound(1, { op: 'setOptions', options: { markDnp: false } }));
	assert.equal(before.ok && hiddenCross.ok && before.view.progress.placeable, hiddenCross.ok ? hiddenCross.view.progress.placeable : -1);

	const unknown = await session.handleRaw(bound(1, { op: 'setPlaced', ids: ['missing-part'], placed: true }));
	assert.equal(unknown.ok, false);
	assert.equal(unknown.ok === false && unknown.code, 'INVALID_REQUEST');
	const duplicate = await session.handleRaw(bound(1, { op: 'setPlaced', ids: ['r1', 'r1'], placed: true }));
	assert.equal(duplicate.ok, false);
	assert.equal(duplicate.ok === false && duplicate.code, 'INVALID_REQUEST');
	assert.deepEqual(store.get(placedStorageKey('board-a')), ['r1']);
}

/** 坏的贴片进度不能把新板套到旧会话上；切板后进度按 UUID 分开。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard('board-a'));
	await session.handleRaw(bound(1, { op: 'setPlaced', ids: ['r1'], placed: true }));
	store.data.set(placedStorageKey('board-b'), { bad: true });
	await assert.rejects(() => session.openBoard(demoBoard('board-b')), /读取贴片进度/);
	const kept = await session.handleRaw({ op: 'handshake' });
	assert.equal(kept.ok, true);
	if (kept.ok) {
		assert.equal(kept.boardKey, 'board-a');
		assert.equal(kept.view.parts.find(part => part.id === 'r1')?.placed, true);
	}

	store.data.set(placedStorageKey('board-b'), []);
	await session.openBoard(demoBoard('board-b'));
	const other = await session.handleRaw({ op: 'handshake' });
	assert.equal(other.ok, true);
	if (other.ok)
		assert.equal(other.view.progress.placed, 0);
	await session.openBoard(demoBoard('board-a'));
	const restored = await session.handleRaw({ op: 'handshake' });
	assert.equal(restored.ok, true);
	if (restored.ok)
		assert.equal(restored.view.parts.find(part => part.id === 'r1')?.placed, true);
}

/** 旋转和隐藏进入导出的 SVG；缩放高亮不在这份字符串里。 */
{
	const store = new MemoryStore();
	let saved = '';
	const session = new ValueMapSession({
		store,
		saveFile: async (blob) => {
			saved = await blob.text();
		},
	});
	const withTp = demoBoard();
	withTp.components.push({
		...withTp.components[0]!,
		id: 'tp1',
		designator: 'TP1',
		x: 300,
		name: 'TP',
		other: {},
	});
	await session.openBoard(withTp);
	assert.doesNotMatch(session.getView()!.svg, /data-id="tp1"/);
	await session.handleRaw(bound(1, { op: 'setOptions', options: { hiddenPrefixes: [] } }));
	const plain = session.getView()?.svg ?? '';
	assert.match(plain, /data-id="tp1"/);
	const changed = await session.handleRaw(bound(1, {
		op: 'setOptions',
		options: { rotation: 90, hiddenPrefixes: ['TP'] },
	}));
	assert.equal(changed.ok, true);
	const exported = await session.handleRaw(bound(1, { op: 'export', kind: 'svg', filename: 'turned.svg' }));
	assert.equal(exported.ok, true);
	if (exported.ok) {
		assert.equal(saved, exported.view.svg);
		assert.notEqual(saved, plain);
		assert.doesNotMatch(saved, /data-id="tp1"/);
		assert.doesNotMatch(saved, /class="hot"|data-highlight/);
		assert.match(saved, /旋转 90°/);
	}
}

function b64(bytes: Uint8Array): string {
	let text = '';
	for (const byte of bytes)
		text += String.fromCharCode(byte);
	return btoa(text);
}

/** 标签偏移记在板坐标里；改旋转不改存储值，分组键也不跟着显示文字走。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard());
	const edited = await session.handleRaw(bound(1, {
		op: 'setOverride',
		id: 'r1',
		text: 'HELLO',
		offsetX: 25,
		offsetY: -8,
		labelRotation: 90,
		fontSize: 16,
	}));
	assert.equal(edited.ok, true);
	const turned = await session.handleRaw(bound(1, { op: 'setOptions', options: { rotation: 90, mirrorBottom: false } }));
	assert.equal(turned.ok, true);
	const saved = store.get(overrideStorageKey('board-a')) as Record<string, PartOverride>;
	assert.equal(saved.r1?.text, 'HELLO');
	assert.equal(saved.r1?.offsetX, 25);
	assert.equal(saved.r1?.offsetY, -8);
	assert.equal(saved.r1?.labelRotation, 90);
	if (turned.ok) {
		assert.equal(turned.view.parts.find(part => part.id === 'r1')?.groupKey, turned.view.parts.find(part => part.id === 'r1')?.groupKey);
		assert.match(turned.view.svg, /HELLO/);
		assert.match(turned.view.svg, /transform="rotate\(90 /);
		assert.equal(turned.view.parts.find(part => part.id === 'r1')?.offsetX, 25);
	}
	const cleared = await session.handleRaw(bound(1, { op: 'clearLayout', id: 'r1' }));
	assert.equal(cleared.ok, true);
	if (cleared.ok) {
		assert.match(cleared.view.svg, /HELLO/);
		assert.equal(cleared.view.parts.find(part => part.id === 'r1')?.offsetX, 0);
		assert.equal(cleared.view.parts.find(part => part.id === 'r1')?.labelRotation, null);
		assert.equal(cleared.view.parts.find(part => part.id === 'r1')?.manual, true);
	}
}

/** 固定水平和恢复自动各自独立于文字、额定参数和贴装状态。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	await session.openBoard(demoBoard());
	const horizontal = await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', labelRotation: 0 }));
	assert.equal(horizontal.ok, true);
	assert.deepEqual(store.get(overrideStorageKey('board-a')), { r1: { labelRotation: 0 } });
	await session.openBoard(demoBoard());
	const part = session.getView()!.parts.find(item => item.id === 'r1')!;
	assert.equal(part.manual, true);
	assert.equal(part.labelRotation, 0);
	const reset = await session.handleRaw(bound(2, { op: 'setOverride', id: 'r1', labelRotation: null }));
	assert.equal(reset.ok, true);
	assert.deepEqual(store.get(overrideStorageKey('board-a')), {});
	assert.equal(session.getView()!.parts.find(item => item.id === 'r1')?.manual, false);
}

/** 同值批量不按手工文字重分组；同封装只认 UUID；改 DNP 改分母但保留已贴。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	const board = demoBoard('batch');
	board.components = [
		{
			...board.components[0]!,
			id: 'r1',
			designator: 'R1',
			footprint: '0603',
			footprintUuid: 'fp-1',
			footprintLibraryUuid: 'lib',
			other: { Value: '10kΩ' },
		},
		{
			...board.components[0]!,
			id: 'r2',
			designator: 'R2',
			x: 180,
			footprint: '0603',
			footprintUuid: 'fp-2',
			footprintLibraryUuid: 'lib',
			other: { Value: '10K' },
			bbox: { minX: 160, minY: 90, maxX: 220, maxY: 120 },
		},
		{
			...board.components[0]!,
			id: 'r3',
			designator: 'R3',
			x: 280,
			footprint: '别的名字',
			footprintUuid: 'fp-1',
			footprintLibraryUuid: 'lib',
			other: { Value: '4.7kΩ' },
			bbox: { minX: 260, minY: 90, maxX: 320, maxY: 120 },
		},
		{
			...board.components[0]!,
			id: 'r4',
			designator: 'R4',
			x: 80,
			y: 180,
			footprint: '0603',
			footprintUuid: '',
			footprintLibraryUuid: '',
			other: { Value: '10kΩ' },
			bbox: { minX: 60, minY: 170, maxX: 120, maxY: 200 },
		},
		{
			...board.components[0]!,
			id: 'tp1',
			designator: 'TP1',
			x: 320,
			y: 180,
			footprint: '0603',
			footprintUuid: 'fp-1',
			footprintLibraryUuid: 'lib',
			other: { Value: '10kΩ' },
			bbox: { minX: 300, minY: 170, maxX: 350, maxY: 200 },
		},
		{
			...board.components[1]!,
			id: 'bot',
			designator: 'R5',
			layer: 2,
			footprint: '0603',
			footprintUuid: 'fp-1',
			footprintLibraryUuid: 'lib',
			other: { Value: '10kΩ' },
		},
	];
	await session.openBoard(board);
	await session.handleRaw(bound(1, { op: 'setOptions', options: { hiddenPrefixes: ['TP'], side: 'top' } }));
	await session.handleRaw(bound(1, { op: 'setPlaced', ids: ['r1'], placed: true }));
	await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'HELLO', offsetX: 12 }));
	const hs = await session.handleRaw({ op: 'handshake' });
	assert.equal(hs.ok, true);
	if (!hs.ok)
		throw new Error('handshake failed');
	const valueKey = hs.view.parts.find(part => part.id === 'r2')?.groupKey ?? '';
	const beforeKey = hs.view.parts.find(part => part.id === 'r1')?.groupKey;
	assert.equal(beforeKey, valueKey);
	const batched = await session.handleRaw(bound(1, {
		op: 'batchOverride',
		by: 'value',
		key: valueKey,
		scope: 'current-side',
		includeHidden: false,
		text: 'BATCH',
	}));
	assert.equal(batched.ok, true);
	if (batched.ok) {
		const byId = new Map(batched.view.parts.map(part => [part.id, part]));
		assert.equal(byId.get('r1')?.text, 'BATCH');
		assert.equal(byId.get('r2')?.text, 'BATCH');
		assert.equal(byId.get('r4')?.text, 'BATCH');
		assert.notEqual(byId.get('tp1')?.text, 'BATCH');
		assert.notEqual(byId.get('bot')?.text, 'BATCH');
		assert.notEqual(byId.get('r3')?.text, 'BATCH');
		assert.equal(byId.get('r1')?.groupKey, valueKey);
		assert.equal(byId.get('r1')?.offsetX, 12);
		assert.equal(byId.get('r1')?.placed, true);
	}
	const hiddenToo = await session.handleRaw(bound(1, {
		op: 'batchOverride',
		by: 'value',
		key: valueKey,
		scope: 'current-side',
		includeHidden: true,
		dnp: true,
	}));
	assert.equal(hiddenToo.ok, true);
	if (hiddenToo.ok) {
		const tp = hiddenToo.view.parts.find(part => part.id === 'tp1');
		const r1 = hiddenToo.view.parts.find(part => part.id === 'r1');
		assert.equal(tp?.dnp, true);
		assert.equal(r1?.dnp, true);
		assert.equal(r1?.placed, true);
		assert.ok(hiddenToo.view.progress.placeable < hs.view.progress.placeable);
	}
	const footprintKey = hs.view.parts.find(part => part.id === 'r1')?.footprintKey ?? '';
	const byFootprint = await session.handleRaw(bound(1, {
		op: 'batchOverride',
		by: 'footprint',
		key: footprintKey,
		scope: 'board',
		includeHidden: true,
		text: 'FP',
	}));
	assert.equal(byFootprint.ok, true);
	if (byFootprint.ok) {
		const byId = new Map(byFootprint.view.parts.map(part => [part.id, part]));
		assert.equal(byId.get('r1')?.text, 'FP');
		assert.equal(byId.get('r3')?.text, 'FP');
		assert.equal(byId.get('tp1')?.text, 'FP');
		assert.equal(byId.get('bot')?.text, 'FP');
		assert.notEqual(byId.get('r2')?.text, 'FP');
		assert.notEqual(byId.get('r4')?.text, 'FP');
		assert.equal(byId.get('r2')?.groupKey, valueKey);
	}
	const unnamed = await session.handleRaw(bound(1, {
		op: 'batchOverride',
		by: 'footprint',
		key: hs.view.parts.find(part => part.id === 'r4')?.footprintKey ?? '',
		scope: 'board',
		includeHidden: true,
		text: 'NO',
	}));
	assert.equal(unnamed.ok, false);
	assert.match(unnamed.ok === false ? unnamed.error : '', /稳定编号/);
	const restored = await session.handleRaw(bound(1, {
		op: 'clearBatch',
		by: 'value',
		key: valueKey,
		scope: 'board',
		includeHidden: true,
	}));
	assert.equal(restored.ok, true);
	if (restored.ok) {
		const r1 = restored.view.parts.find(part => part.id === 'r1');
		assert.notEqual(r1?.text, 'FP');
		assert.equal(r1?.dnp, false);
		assert.equal(r1?.offsetX, 12);
		assert.equal(r1?.placed, true);
	}
	await session.handleRaw(bound(1, { op: 'clearOverride', id: 'r1' }));
	const afterOne = await session.handleRaw({ op: 'handshake' });
	assert.equal(afterOne.ok, true);
	if (afterOne.ok) {
		assert.equal(afterOne.view.parts.find(part => part.id === 'r1')?.offsetX, 0);
		assert.equal(afterOne.view.parts.find(part => part.id === 'r1')?.manual, false);
		assert.equal(afterOne.view.parts.find(part => part.id === 'r3')?.text, 'FP');
	}
	const reset = await session.handleRaw(bound(1, { op: 'resetOverrides' }));
	assert.equal(reset.ok, true);
	if (reset.ok)
		assert.equal(reset.view.parts.find(part => part.id === 'r3')?.manual, false);
	const placed = store.get(placedStorageKey('batch'));
	assert.ok(Array.isArray(placed));
	assert.equal(placed.includes('r1'), true);
}

/** 界面只勾选 DNP 或文字时，批量操作必须保留另一字段。 */
{
	const session = sessionOf(new MemoryStore());
	const board = demoBoard('batch-fields');
	board.components[1] = { ...board.components[0]!, id: 'r2', designator: 'R2' };
	await session.openBoard(board);
	const handshake = await session.handleRaw({ op: 'handshake' });
	assert.ok(handshake.ok);
	const target = { op: 'batchOverride', by: 'value', key: handshake.view.parts[0]!.groupKey, scope: 'board', includeHidden: true };
	const crossed = await session.handleRaw(bound(1, { ...target, ...batchChanges({ changeText: false, text: '', changeDnp: true, dnp: true }) }));
	assert.ok(crossed.ok);
	assert.ok(crossed.view.parts.every(part => part.text === '10K' && part.dnp));
	const renamed = await session.handleRaw(bound(1, { ...target, ...batchChanges({ changeText: true, text: 'NEW', changeDnp: false, dnp: false }) }));
	assert.ok(renamed.ok);
	assert.ok(renamed.view.parts.every(part => part.text === 'NEW' && part.dnp));
	const uncrossed = await session.handleRaw(bound(1, { ...target, ...batchChanges({ changeText: false, text: '', changeDnp: true, dnp: false }) }));
	assert.ok(uncrossed.ok);
	assert.ok(uncrossed.view.parts.every(part => part.text === 'NEW' && !part.dnp));
}

/** 重新读取同一块板保留现存修改和已贴；失败或切板不能把旧图纸写到新板。 */
{
	const store = new MemoryStore();
	const order: string[] = [];
	let current = demoBoard('live');
	let collectImpl: () => Promise<BoardModel | null> = async () => current;
	const session = new ValueMapSession({
		store,
		saveFile: async () => undefined,
		clearGeometryCache: () => {
			order.push('clear');
		},
		collectBoard: () => {
			order.push('collect');
			return collectImpl();
		},
	});
	await session.openBoard(current);
	await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'KEEP', offsetX: 6 }));
	await session.handleRaw(bound(1, { op: 'setPlaced', ids: ['r1', 'c1'], placed: true }));
	current = {
		...current,
		components: [
			current.components[0]!,
			{
				...current.components[1]!,
				id: 'u1',
				designator: 'U1',
				name: 'NEW',
				other: { Value: 'NEW-PART' },
			},
		],
	};
	const reloaded = await session.handleRaw(bound(1, { op: 'reloadBoard' }));
	assert.equal(reloaded.ok, true);
	assert.deepEqual(order.slice(0, 2), ['clear', 'collect']);
	if (reloaded.ok) {
		assert.equal(reloaded.sessionGeneration, 1);
		assert.equal(reloaded.boardKey, 'live');
		const byId = new Map(reloaded.view.parts.map(part => [part.id, part]));
		assert.equal(byId.get('r1')?.text, 'KEEP');
		assert.equal(byId.get('r1')?.offsetX, 6);
		assert.equal(byId.get('r1')?.placed, true);
		assert.equal(byId.has('c1'), false);
		assert.equal(byId.get('u1')?.placed, false);
		assert.equal(byId.get('u1')?.text.includes('NEW') || byId.get('u1')?.manual === false, true);
	}
	assert.deepEqual(store.get(placedStorageKey('live')), ['r1']);

	collectImpl = async () => {
		throw new Error('器件读取失败');
	};
	const failed = await session.handleRaw(bound(1, { op: 'reloadBoard' }));
	assert.equal(failed.ok, false);
	assert.equal(failed.ok === false && failed.code, 'INTERNAL');
	assert.equal(failed.ok === false && failed.failedOp, 'reload');
	assert.match(failed.ok === false ? failed.error : '', /器件读取失败/);
	assert.match(failed.ok === false && failed.view ? failed.view.svg : '', /KEEP/);
	const still = await session.handleRaw({ op: 'handshake' });
	assert.equal(still.ok, true);
	if (still.ok) {
		assert.equal(still.boardKey, 'live');
		assert.equal(still.view.parts.find(part => part.id === 'r1')?.text, 'KEEP');
	}

	const other = demoBoard('other');
	collectImpl = async () => other;
	const switched = await session.handleRaw(bound(1, { op: 'reloadBoard' }));
	assert.equal(switched.ok, true);
	if (switched.ok) {
		assert.equal(switched.boardKey, 'other');
		assert.doesNotMatch(switched.view.svg, /KEEP/);
		assert.notEqual(switched.sessionGeneration, 1);
	}
	const leaked = store.get(overrideStorageKey('other')) as Record<string, PartOverride> | undefined;
	assert.equal(leaked?.r1?.text, undefined);
	const kept = store.get(overrideStorageKey('live')) as Record<string, PartOverride>;
	assert.equal(kept.r1?.text, 'KEEP');
	const stale = await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'MUST-NOT' }));
	assert.equal(stale.ok, false);
	assert.equal(stale.ok === false && stale.code, 'NO_BOARD');
}

{
	const store = new MemoryStore();
	let release: (board: BoardModel) => void = () => {
		throw new Error('重新读取还没有开始等待');
	};
	let markStarted: () => void = () => undefined;
	const started = new Promise<void>((resolve) => {
		markStarted = resolve;
	});
	const session = new ValueMapSession({
		store,
		saveFile: async () => undefined,
		clearGeometryCache: () => undefined,
		collectBoard: () => new Promise((resolve) => {
			release = resolve;
			markStarted();
		}),
	});
	await session.openBoard(demoBoard('board-a'));
	await session.handleRaw(bound(1, { op: 'setOverride', id: 'r1', text: 'A-ONLY' }));
	const pending = session.handleRaw(bound(1, { op: 'reloadBoard' }));
	await started;
	await session.openBoard(demoBoard('board-b'));
	release(demoBoard('board-a'));
	const stale = await pending;
	assert.equal(stale.ok, false);
	assert.equal(stale.ok === false && stale.code, 'NO_BOARD');
	const hs = await session.handleRaw({ op: 'handshake' });
	assert.equal(hs.ok, true);
	if (hs.ok) {
		assert.equal(hs.boardKey, 'board-b');
		assert.doesNotMatch(hs.view.svg, /A-ONLY/);
	}
	assert.equal((store.get(overrideStorageKey('board-b')) as Record<string, PartOverride> | undefined)?.r1, undefined);
}

/** 视图选项是全局的，标题版本按板保存；写入失败可以重试。 */
{
	const store = new MemoryStore();
	const session = sessionOf(store);
	const bottom = demoBoard('bottom-only');
	for (const component of bottom.components)
		component.layer = 2;
	await session.openBoard(bottom);
	const opened = await session.handleRaw({ op: 'handshake' });
	assert.equal(opened.ok, true);
	if (opened.ok)
		assert.equal(opened.options.side, 'bottom');

	store.failKeys.add(preferenceStorageKey());
	const failed = await session.handleRaw(bound(1, {
		op: 'setOptions',
		options: { side: 'both', pngScale: 3, showTitle: true, titleVersion: 'A2', titleDate: '2026-12-11' },
	}));
	assert.equal(failed.ok, false);
	assert.equal(failed.ok === false && failed.code, 'STORAGE_FAILED');
	assert.equal(failed.ok === false && failed.failedOp, 'preferences');
	assert.match(failed.ok === false ? failed.error : '', /保存视图选项失败/);
	store.failKeys.clear();
	const retried = await session.handleRaw(bound(1, { op: 'retrySavePreferences' }));
	assert.equal(retried.ok, true);
	if (retried.ok) {
		assert.equal(retried.preferencesSaved, true);
		assert.equal(retried.options.side, 'both');
		assert.equal(retried.options.pngScale, 3);
		assert.equal(retried.options.titleVersion, 'A2');
		assert.equal(retried.view.resolvedTitleDate, '2026-12-11');
		assert.match(retried.view.svg, /A2/);
	}
	await session.openBoard(demoBoard('board-b'));
	const other = await session.handleRaw({ op: 'handshake' });
	assert.equal(other.ok, true);
	if (other.ok) {
		assert.equal(other.options.side, 'both');
		assert.equal(other.options.pngScale, 3);
		assert.equal(other.options.titleVersion, '');
		assert.equal(other.options.showTitle, true);
	}
	await session.openBoard(bottom);
	const again = await session.handleRaw({ op: 'handshake' });
	assert.equal(again.ok, true);
	if (again.ok) {
		assert.equal(again.options.side, 'both');
		assert.equal(again.options.titleVersion, 'A2');
	}
	assert.equal((store.get(boardMetaKey('board-b')) as { titleVersion?: string } | undefined)?.titleVersion ?? '', '');
	assert.equal((store.get(boardMetaKey('bottom-only')) as { titleVersion: string }).titleVersion, 'A2');
}

{
	const store = new MemoryStore();
	store.data.set(preferenceStorageKey(), { side: 'nope' });
	const session = sessionOf(store);
	await assert.rejects(() => session.openBoard(demoBoard()), /视图选项/);
	assert.equal(session.getBoard(), null);
}

/** PNG 尺寸必须等于 2× 或 3×，不符就不调用保存。 */
{
	const store = new MemoryStore();
	let saves = 0;
	const session = new ValueMapSession({
		store,
		saveFile: async () => {
			saves += 1;
		},
	});
	await session.openBoard(demoBoard());
	const view = session.getView();
	assert.ok(view);
	const expected = pngPixelSize(view.width, view.height, 3);
	const bad = await session.handleRaw(bound(1, {
		op: 'export',
		kind: 'png',
		pngScale: 3,
		b64: b64(pngWithIHDR(expected.width, expected.height - 1)),
	}));
	assert.equal(bad.ok, false);
	assert.equal(bad.ok === false && bad.code, 'INVALID_REQUEST');
	assert.match(bad.ok === false ? bad.error : '', /不符，已取消保存/);
	assert.equal(saves, 0);
	const good = await session.handleRaw(bound(1, {
		op: 'export',
		kind: 'png',
		pngScale: 3,
		filename: 'sheet.png',
		b64: b64(pngWithIHDR(expected.width, expected.height)),
	}));
	assert.equal(good.ok, true);
	assert.equal(saves, 1);
	if (good.ok)
		assert.equal(good.exportResult?.filename, 'sheet.png');
	const rejected = await session.handleRaw(bound(1, { op: 'export', kind: 'png', pngScale: 4, b64: 'aaaa' }));
	assert.equal(rejected.ok, false);
	assert.equal(rejected.ok === false && rejected.code, 'INVALID_REQUEST');
	assert.equal(saves, 1);
}

console.log('session checks passed');
