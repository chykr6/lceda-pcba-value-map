import type { PartOverride } from './model';
import { parseOverrides } from './protocol';

const OVERRIDE_KEY_PREFIX = 'pcba-value-map:overrides:';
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

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
