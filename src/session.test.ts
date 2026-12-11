import type { BoardModel, PartOverride } from './model';
import type { LegacyLocalStore, OverrideStore } from './storage';
import assert from 'node:assert/strict';
import { ValueMapSession } from './session';
import { overrideStorageKey, placedStorageKey } from './storage';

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
	const plain = session.getView()?.svg ?? '';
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

console.log('session checks passed');
