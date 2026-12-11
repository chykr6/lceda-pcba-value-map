import type { BoardMeta, PartOverride, ViewPreferences } from './model';
import { parseOverrides, parseStoredBoardMeta, parseStoredPreferences } from './protocol';

const OVERRIDE_KEY_PREFIX = 'pcba-value-map:overrides:';
const PLACED_KEY_PREFIX = 'pcba-value-map:placed:';
const META_KEY_PREFIX = 'pcba-value-map:meta:';
const PREFERENCE_KEY = 'pcba-value-map:preferences';
const LEGACY_LOCAL_PREFIX = 'pcba-value-map:';
const MIGRATION_FLAG_PREFIX = 'pcba-value-map:migrated-ls:';

export interface OverrideStore {
	get: (key: string) => unknown;
	set: (key: string, value: unknown) => Promise<boolean>;
}

export interface LegacyLocalStore {
	getItem: (key: string) => string | null;
	removeItem: (key: string) => void;
}

export function overrideStorageKey(boardKey: string): string {
	return `${OVERRIDE_KEY_PREFIX}${boardKey}`;
}

export function placedStorageKey(boardKey: string): string {
	return `${PLACED_KEY_PREFIX}${boardKey}`;
}

export function boardMetaKey(boardKey: string): string {
	return `${META_KEY_PREFIX}${boardKey}`;
}

export function preferenceStorageKey(): string {
	return PREFERENCE_KEY;
}

export function createHostOverrideStore(): OverrideStore {
	return {
		get(key: string): unknown {
			return eda.sys_Storage.getExtensionUserConfig(key);
		},
		async set(key: string, value: unknown): Promise<boolean> {
			return eda.sys_Storage.setExtensionUserConfig(key, value);
		},
	};
}

export function createLegacyLocalStore(): LegacyLocalStore | null {
	try {
		const storage = globalThis.localStorage;
		if (!storage)
			return null;
		return storage;
	}
	catch {
		return null;
	}
}

/**
 * 读取 PCB 手工修改。优先 sys_Storage；若空且 localStorage 仍有旧缓存，则一次性迁移。
 * 迁移写入失败时保留旧缓存并抛错，不静默清空。
 */
export async function loadOverridesForBoard(
	boardKey: string,
	store: OverrideStore,
	legacy: LegacyLocalStore | null = null,
): Promise<{ overrides: Record<string, PartOverride>; migratedFromLegacy: boolean }> {
	const key = overrideStorageKey(boardKey);
	const current = store.get(key);
	if (current !== undefined && current !== null) {
		return {
			overrides: parseOverrides(current),
			migratedFromLegacy: false,
		};
	}

	if (!legacy)
		return { overrides: {}, migratedFromLegacy: false };

	const migrationFlag = `${MIGRATION_FLAG_PREFIX}${boardKey}`;
	if (store.get(migrationFlag) === true)
		return { overrides: {}, migratedFromLegacy: false };

	const legacyKey = `${LEGACY_LOCAL_PREFIX}${boardKey}`;
	let raw: string | null = null;
	try {
		raw = legacy.getItem(legacyKey);
	}
	catch (error) {
		throw new Error(`读取旧版 localStorage 失败：${errorText(error)}`);
	}
	if (!raw)
		return { overrides: {}, migratedFromLegacy: false };

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	}
	catch (error) {
		throw new Error(`旧版手工修改 JSON 无效（${legacyKey}）：${errorText(error)}`);
	}
	const overrides = parseOverrides(parsed);
	const saved = await store.set(key, overrides);
	if (!saved)
		throw new Error(`迁移旧版手工修改到 sys_Storage 失败：写入 ${key} 返回 false`);
	const flagged = await store.set(migrationFlag, true);
	if (!flagged)
		throw new Error(`迁移标记写入失败：${migrationFlag}`);
	try {
		legacy.removeItem(legacyKey);
	}
	catch (error) {
		throw new Error(`旧缓存已迁移，但删除 localStorage ${legacyKey} 失败：${errorText(error)}`);
	}
	return { overrides, migratedFromLegacy: true };
}

export function parsePlacedIds(value: unknown): string[] {
	if (value == null)
		return [];
	if (!Array.isArray(value))
		throw new Error('贴片进度缓存格式无效：需要字符串数组');
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item !== 'string' || !item)
			throw new Error('贴片进度缓存格式无效：元素必须是非空字符串');
		if (seen.has(item))
			throw new Error(`贴片进度缓存格式无效：重复元件 ${item}`);
		seen.add(item);
		ids.push(item);
	}
	return ids;
}

export async function loadPlacedForBoard(boardKey: string, store: OverrideStore): Promise<string[]> {
	const key = placedStorageKey(boardKey);
	let current: unknown;
	try {
		current = store.get(key);
	}
	catch (error) {
		throw new Error(`读取贴片进度失败（${key}）：${errorText(error)}`);
	}
	try {
		return parsePlacedIds(current);
	}
	catch (error) {
		throw new Error(`读取贴片进度失败（${key}）：${errorText(error)}`);
	}
}

export async function savePlacedForBoard(boardKey: string, ids: readonly string[], store: OverrideStore): Promise<void> {
	const key = placedStorageKey(boardKey);
	const saved = await store.set(key, [...ids]);
	if (!saved)
		throw new Error(`sys_Storage 写入失败：${key} 返回 false`);
}

export async function saveOverridesForBoard(
	boardKey: string,
	overrides: Record<string, PartOverride>,
	store: OverrideStore,
): Promise<void> {
	const key = overrideStorageKey(boardKey);
	const saved = await store.set(key, overrides);
	if (!saved)
		throw new Error(`sys_Storage 写入失败：${key} 返回 false`);
}

export function loadPreferences(store: OverrideStore): ViewPreferences | null {
	const key = preferenceStorageKey();
	let current: unknown;
	try {
		current = store.get(key);
	}
	catch (error) {
		throw new Error(`读取视图选项失败（${key}）：${errorText(error)}`);
	}
	try {
		return parseStoredPreferences(current);
	}
	catch (error) {
		throw new Error(`读取视图选项失败（${key}）：${errorText(error)}`);
	}
}

export async function savePreferences(preferences: ViewPreferences, store: OverrideStore): Promise<void> {
	const key = preferenceStorageKey();
	const saved = await store.set(key, preferences);
	if (!saved)
		throw new Error(`sys_Storage 写入失败：${key} 返回 false`);
}

export function loadBoardMeta(boardKey: string, store: OverrideStore): BoardMeta {
	const key = boardMetaKey(boardKey);
	let current: unknown;
	try {
		current = store.get(key);
	}
	catch (error) {
		throw new Error(`读取标题栏失败（${key}）：${errorText(error)}`);
	}
	try {
		return parseStoredBoardMeta(current);
	}
	catch (error) {
		throw new Error(`读取标题栏失败（${key}）：${errorText(error)}`);
	}
}

export async function saveBoardMeta(boardKey: string, meta: BoardMeta, store: OverrideStore): Promise<void> {
	const key = boardMetaKey(boardKey);
	const saved = await store.set(key, meta);
	if (!saved)
		throw new Error(`sys_Storage 写入失败：${key} 返回 false`);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
