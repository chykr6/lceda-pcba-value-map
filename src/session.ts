import type { BoardMeta, BoardModel, PartOverride, PngScale, RenderOptions, SheetView, ViewPreferences } from './model';
import type { ClientRequest, RpcReply } from './protocol';
import type { LegacyLocalStore, OverrideStore } from './storage';
import { batchRejection, describeBatch } from './batch';
import { normalizeOverride } from './label-adjust';
import { isPngScale, pngPixelSize, readPngSize } from './png';
import { formatSheetDate, parseClientRequest, preferencesFromOptions } from './protocol';
import { defaultOptions, renderSheet } from './render';
import { loadBoardMeta, loadOverridesForBoard, loadPlacedForBoard, loadPreferences, saveBoardMeta, saveOverridesForBoard, savePlacedForBoard, savePreferences } from './storage';

export interface SaveFileFn {
	(blob: Blob, filename: string): Promise<void>;
}

export interface SessionDeps {
	store: OverrideStore;
	legacy?: LegacyLocalStore | null;
	saveFile: SaveFileFn;
	collectBoard?: () => Promise<BoardModel | null>;
	clearGeometryCache?: () => void;
	now?: () => Date;
}

interface LoadedBoardState {
	overrides: Record<string, PartOverride>;
	migratedFromLegacy: boolean;
	placedIds: string[];
	preferences: ViewPreferences | null;
	meta: BoardMeta;
}

/**
 * 主线程会话：PCB 读取结果、渲染、持久化与按序请求处理。
 * IFrame 只发 RPC，不直接改板。
 */
export class ValueMapSession {
	private model: BoardModel | null = null;
	private options: RenderOptions = defaultOptions();
	private overrides: Record<string, PartOverride> = {};
	private placed = new Set<string>();
	private lastView: SheetView | null = null;
	private overridesSaved = true;
	private placedSaved = true;
	private preferencesSaved = true;
	private chain: Promise<void> = Promise.resolve();
	private openGeneration = 0;
	private opening = false;

	constructor(private readonly deps: SessionDeps) {}

	/** 打开/切换 PCB 前调用。替换模型并按 UUID 加载修改。 */
	async openBoard(board: BoardModel): Promise<{ migratedFromLegacy: boolean }> {
		this.openGeneration += 1;
		const generation = this.openGeneration;
		this.opening = true;
		try {
			const loaded = await this.readBoardState(board.key, generation);
			if (generation !== this.openGeneration)
				throw new Error('打开 PCB 被更新的打开请求抢占');
			this.commitOpenedBoard(board, loaded);
			return { migratedFromLegacy: loaded.migratedFromLegacy };
		}
		finally {
			if (generation === this.openGeneration)
				this.opening = false;
		}
	}

	getView(): SheetView | null {
		return this.lastView;
	}

	getBoard(): BoardModel | null {
		return this.model;
	}

	getOptions(): RenderOptions {
		return this.options;
	}

	/** 所有 RPC 经此入口，严格按到达顺序串行执行。 */
	handleRaw(raw: unknown): Promise<RpcReply> {
		return this.enqueue(async () => {
			try {
				const request = parseClientRequest(raw);
				return await this.handle(request);
			}
			catch (error) {
				return fail(error);
			}
		});
	}

	async handle(request: ClientRequest): Promise<RpcReply> {
		const generation = this.openGeneration;
		if (this.opening) {
			return {
				ok: false,
				code: 'NO_BOARD',
				error: 'PCB 正在切换，请重新握手获取当前图纸。',
			};
		}
		const board = this.model;
		if (!board || !this.lastView) {
			return {
				ok: false,
				code: 'NO_BOARD',
				error: '主线程尚未加载 PCB。请从菜单重新打开「生成贴片元件值图」。',
			};
		}
		if (request.op !== 'handshake' && request.sessionGeneration !== generation) {
			return {
				ok: false,
				code: 'NO_BOARD',
				error: '预览窗口仍连接到之前的 PCB，请重新握手获取当前图纸。',
			};
		}

		switch (request.op) {
			case 'handshake':
				return this.okReply(generation);
			case 'setOptions':
				this.options = { ...this.options, ...request.options };
				this.rebuildView();
				return await this.persistPreferencesAndReply(board.key, generation);
			case 'setOverride':
				return await this.writeOverride(board, request, generation);
			case 'clearOverride':
				return await this.clearOne(board, request.id, generation);
			case 'clearLayout':
				return await this.clearLayout(board, request.id, generation);
			case 'resetOverrides':
				this.overrides = {};
				this.rebuildView();
				return await this.persistAndReply(board.key, generation);
			case 'retrySaveOverrides':
				return await this.persistAndReply(board.key, generation);
			case 'batchOverride':
				return await this.batchEdit(board, request, generation);
			case 'clearBatch':
				return await this.batchEdit(board, request, generation);
			case 'setPlaced':
				return await this.writePlaced(board, request.ids, request.placed, generation);
			case 'retrySavePlaced':
				return await this.persistPlacedAndReply(board.key, generation);
			case 'retrySavePreferences':
				return await this.persistPreferencesAndReply(board.key, generation);
			case 'reloadBoard':
				return await this.reload(generation);
			case 'export':
				return await this.exportSheet(request.kind, request.filename, request.b64, request.pngScale, generation);
			default: {
				const _never: never = request;
				return {
					ok: false,
					code: 'INVALID_REQUEST',
					error: `未处理的操作：${JSON.stringify(_never)}`,
				};
			}
		}
	}

	private async readBoardState(boardKey: string, generation: number): Promise<LoadedBoardState> {
		const loaded = await loadOverridesForBoard(boardKey, this.deps.store, this.deps.legacy ?? null);
		if (generation !== this.openGeneration)
			throw new Error('打开 PCB 被更新的打开请求抢占');
		const placedIds = await loadPlacedForBoard(boardKey, this.deps.store);
		if (generation !== this.openGeneration)
			throw new Error('打开 PCB 被更新的打开请求抢占');
		const preferences = loadPreferences(this.deps.store);
		if (generation !== this.openGeneration)
			throw new Error('打开 PCB 被更新的打开请求抢占');
		const meta = loadBoardMeta(boardKey, this.deps.store);
		if (generation !== this.openGeneration)
			throw new Error('打开 PCB 被更新的打开请求抢占');
		return {
			overrides: loaded.overrides,
			migratedFromLegacy: loaded.migratedFromLegacy,
			placedIds,
			preferences,
			meta,
		};
	}

	private commitOpenedBoard(board: BoardModel, loaded: LoadedBoardState): void {
		const options = loaded.preferences
			? {
					...defaultOptions(),
					...loaded.preferences,
					hiddenPrefixes: [...loaded.preferences.hiddenPrefixes],
				}
			: defaultOptions();
		if (!loaded.preferences) {
			const bottoms = board.components.filter(component => component.layer === 2).length;
			if (bottoms === board.components.length && bottoms > 0)
				options.side = 'bottom';
		}
		options.titleVersion = loaded.meta.titleVersion;
		options.titleDate = loaded.meta.titleDate;
		const placed = new Set(loaded.placedIds);
		this.model = board;
		this.options = options;
		this.overrides = loaded.overrides;
		this.placed = placed;
		this.overridesSaved = true;
		this.placedSaved = true;
		this.preferencesSaved = true;
		this.lastView = renderSheet(board, options, loaded.overrides, placed, this.today());
	}

	private async writeOverride(board: BoardModel, request: Extract<ClientRequest, { op: 'setOverride' }>, generation: number): Promise<RpcReply> {
		const missing = this.missingComponent(board, request.id);
		if (missing)
			return missing;
		const next: PartOverride = { ...(this.overrides[request.id] ?? {}) };
		if (request.text !== undefined)
			next.text = request.text;
		if (request.dnp !== undefined)
			next.dnp = request.dnp;
		if (request.labelRotation === null)
			delete next.labelRotation;
		else if (request.labelRotation !== undefined)
			next.labelRotation = request.labelRotation;
		if (request.offsetX !== undefined)
			next.offsetX = request.offsetX;
		if (request.offsetY !== undefined)
			next.offsetY = request.offsetY;
		if (request.fontSize === null)
			delete next.fontSize;
		else if (request.fontSize !== undefined)
			next.fontSize = request.fontSize;
		const normalized = normalizeOverride(next);
		if (normalized)
			this.overrides[request.id] = normalized;
		else
			delete this.overrides[request.id];
		this.rebuildView();
		return await this.persistAndReply(board.key, generation);
	}

	private async clearOne(board: BoardModel, id: string, generation: number): Promise<RpcReply> {
		const missing = this.missingComponent(board, id);
		if (missing)
			return missing;
		delete this.overrides[id];
		this.rebuildView();
		return await this.persistAndReply(board.key, generation);
	}

	private async clearLayout(board: BoardModel, id: string, generation: number): Promise<RpcReply> {
		const missing = this.missingComponent(board, id);
		if (missing)
			return missing;
		const current = this.overrides[id];
		if (!current)
			return this.okReply(generation);
		const next: PartOverride = { ...current };
		delete next.labelRotation;
		delete next.offsetX;
		delete next.offsetY;
		delete next.fontSize;
		const normalized = normalizeOverride(next);
		if (normalized)
			this.overrides[id] = normalized;
		else
			delete this.overrides[id];
		this.rebuildView();
		return await this.persistAndReply(board.key, generation);
	}

	private async batchEdit(
		board: BoardModel,
		request: Extract<ClientRequest, { op: 'batchOverride' | 'clearBatch' }>,
		generation: number,
	): Promise<RpcReply> {
		if (!this.lastView)
			return switchedOrMissing(generation, this.openGeneration);
		const query = {
			by: request.by,
			key: request.key,
			scope: request.scope,
			includeHidden: request.includeHidden,
			side: this.options.side,
		};
		const described = describeBatch(this.lastView.parts, query);
		const rejection = batchRejection(this.lastView.parts, query, described);
		if (rejection) {
			return {
				ok: false,
				code: 'INVALID_REQUEST',
				error: rejection,
			};
		}
		for (const id of described.ids) {
			const missing = this.missingComponent(board, id);
			if (missing)
				return missing;
		}
		for (const id of described.ids) {
			const next: PartOverride = { ...(this.overrides[id] ?? {}) };
			if (request.op === 'clearBatch') {
				delete next.text;
				delete next.dnp;
			}
			else {
				if (request.text !== undefined)
					next.text = request.text;
				if (request.dnp !== undefined)
					next.dnp = request.dnp;
			}
			const normalized = normalizeOverride(next);
			if (normalized)
				this.overrides[id] = normalized;
			else
				delete this.overrides[id];
		}
		this.rebuildView();
		return await this.persistAndReply(board.key, generation);
	}

	private async writePlaced(board: BoardModel, ids: string[], placed: boolean, generation: number): Promise<RpcReply> {
		for (const id of ids) {
			const missing = this.missingComponent(board, id);
			if (missing)
				return missing;
		}
		for (const id of ids) {
			if (placed)
				this.placed.add(id);
			else
				this.placed.delete(id);
		}
		this.rebuildView();
		return await this.persistPlacedAndReply(board.key, generation);
	}

	private async reload(seen: number): Promise<RpcReply> {
		if (!this.deps.collectBoard || !this.deps.clearGeometryCache)
			return this.failReload(new Error('重新读取 PCB 未接通主线程读取函数'));
		this.deps.clearGeometryCache();
		let board: BoardModel | null;
		try {
			board = await this.deps.collectBoard();
		}
		catch (error) {
			if (seen !== this.openGeneration || this.opening)
				return switchedOrMissing(seen, this.openGeneration);
			return this.failReload(error);
		}
		if (seen !== this.openGeneration || this.opening || !this.model)
			return switchedOrMissing(seen, this.openGeneration);
		if (!board)
			return this.failReload(new Error('当前没有打开的 PCB'));
		if (board.key !== this.model.key)
			return await this.reloadAsSwitch(board, seen);

		const pruned = pruneBoardState(this.overrides, this.placed, board);
		this.model = board;
		this.overrides = pruned.overrides;
		this.placed = pruned.placed;
		this.rebuildView();
		if (pruned.overridesChanged)
			this.overridesSaved = false;
		if (pruned.placedChanged)
			this.placedSaved = false;
		if (pruned.overridesChanged) {
			const saved = await this.persistAndReply(board.key, seen);
			if (!saved.ok)
				return saved;
		}
		if (seen !== this.openGeneration || this.model?.key !== board.key)
			return switchedOrMissing(seen, this.openGeneration);
		if (pruned.placedChanged) {
			const saved = await this.persistPlacedAndReply(board.key, seen);
			if (!saved.ok)
				return saved;
		}
		if (seen !== this.openGeneration || this.model?.key !== board.key)
			return switchedOrMissing(seen, this.openGeneration);
		return this.okReply(seen);
	}

	private async reloadAsSwitch(board: BoardModel, seen: number): Promise<RpcReply> {
		let loaded: LoadedBoardState;
		try {
			loaded = await this.readBoardState(board.key, seen);
		}
		catch (error) {
			if (seen !== this.openGeneration || this.opening)
				return switchedOrMissing(seen, this.openGeneration);
			return this.failReload(error);
		}
		if (seen !== this.openGeneration || this.opening || !this.model)
			return switchedOrMissing(seen, this.openGeneration);
		this.openGeneration += 1;
		this.commitOpenedBoard(board, loaded);
		return this.okReply(this.openGeneration);
	}

	private failReload(error: unknown): RpcReply {
		return {
			ok: false,
			code: 'INTERNAL',
			failedOp: 'reload',
			error: `重新读取 PCB 失败：${errorText(error)}。当前图纸未替换。`,
			view: this.lastView ?? undefined,
			options: this.options,
			boardKey: this.model?.key,
			boardName: this.model?.name,
			overridesSaved: this.overridesSaved,
			placedSaved: this.placedSaved,
			preferencesSaved: this.preferencesSaved,
		};
	}

	private missingComponent(board: BoardModel, id: string): RpcReply | null {
		if (board.components.some(component => component.id === id))
			return null;
		return {
			ok: false,
			code: 'INVALID_REQUEST',
			error: `板上没有元件 ${id}`,
		};
	}

	private decodePng(b64: string | undefined, pngScale: PngScale | undefined): { bytes: Uint8Array } | RpcReply {
		if (!this.lastView)
			return switchedOrMissing(this.openGeneration, this.openGeneration);
		if (!b64)
			return { ok: false, code: 'INVALID_REQUEST', error: '导出 PNG 缺少 b64' };
		const scale = pngScale ?? this.options.pngScale;
		if (!isPngScale(scale))
			return { ok: false, code: 'INVALID_REQUEST', error: 'PNG 倍数只支持 2 或 3' };
		let bytes: Uint8Array;
		let actual: { width: number; height: number };
		try {
			bytes = decodeB64(b64);
			actual = readPngSize(bytes);
		}
		catch (error) {
			return { ok: false, code: 'INVALID_REQUEST', error: `PNG 无法读取尺寸：${errorText(error)}` };
		}
		const expected = pngPixelSize(this.lastView.width, this.lastView.height, scale);
		if (actual.width !== expected.width || actual.height !== expected.height) {
			return {
				ok: false,
				code: 'INVALID_REQUEST',
				error: `PNG 像素为 ${actual.width}×${actual.height}，与 ${scale}× 图纸 ${expected.width}×${expected.height} 不符，已取消保存`,
			};
		}
		return { bytes };
	}

	private async exportSheet(
		kind: 'svg' | 'png',
		filename: string | undefined,
		b64: string | undefined,
		pngScale: PngScale | undefined,
		generation: number,
	): Promise<RpcReply> {
		if (!this.lastView || !this.model)
			return switchedOrMissing(generation, this.openGeneration);
		const name = (filename && filename.trim()) || `${this.lastView.filename}.${kind}`;
		const svg = this.lastView.svg;
		try {
			if (kind === 'png') {
				const decoded = this.decodePng(b64, pngScale);
				if ('ok' in decoded)
					return decoded;
				await this.deps.saveFile(pngBlob(decoded.bytes), name);
			}
			else {
				await this.deps.saveFile(new Blob([svg], { type: 'image/svg+xml' }), name);
			}
			if (generation !== this.openGeneration)
				return switchedOrMissing(generation, this.openGeneration);
			return {
				...this.okReply(generation) as Extract<RpcReply, { ok: true }>,
				exportResult: {
					kind,
					filename: name,
					outcome: 'save-requested',
				},
			};
		}
		catch (error) {
			return {
				ok: false,
				code: 'SAVE_FAILED',
				error: `导出失败（${name}）：${errorText(error)}`,
				failedOp: 'export',
			};
		}
	}

	private async persistAndReply(boardKey: string, generation: number): Promise<RpcReply> {
		if (generation !== this.openGeneration || !this.model || this.model.key !== boardKey || !this.lastView)
			return switchedOrMissing(generation, this.openGeneration);
		const snapshot = cloneOverrides(this.overrides);
		const view = this.lastView;
		const options = this.options;
		const boardName = this.model.name;
		try {
			await saveOverridesForBoard(boardKey, snapshot, this.deps.store);
			if (generation !== this.openGeneration || this.model?.key !== boardKey)
				return switchedOrMissing(generation, this.openGeneration);
			this.overridesSaved = true;
			return this.okReply(generation);
		}
		catch (error) {
			if (generation !== this.openGeneration || this.model?.key !== boardKey)
				return switchedOrMissing(generation, this.openGeneration);
			this.overridesSaved = false;
			return {
				ok: false,
				code: 'STORAGE_FAILED',
				failedOp: 'overrides',
				error: `保存手工修改失败：${errorText(error)}`,
				view,
				options,
				boardKey,
				boardName,
				overridesSaved: false,
				placedSaved: this.placedSaved,
				preferencesSaved: this.preferencesSaved,
			};
		}
	}

	private async persistPlacedAndReply(boardKey: string, generation: number): Promise<RpcReply> {
		if (generation !== this.openGeneration || !this.model || this.model.key !== boardKey || !this.lastView)
			return switchedOrMissing(generation, this.openGeneration);
		const snapshot = [...this.placed].sort();
		const view = this.lastView;
		const options = this.options;
		const boardName = this.model.name;
		try {
			await savePlacedForBoard(boardKey, snapshot, this.deps.store);
			if (generation !== this.openGeneration || this.model?.key !== boardKey)
				return switchedOrMissing(generation, this.openGeneration);
			this.placedSaved = true;
			return this.okReply(generation);
		}
		catch (error) {
			if (generation !== this.openGeneration || this.model?.key !== boardKey)
				return switchedOrMissing(generation, this.openGeneration);
			this.placedSaved = false;
			return {
				ok: false,
				code: 'STORAGE_FAILED',
				failedOp: 'placed',
				error: `保存贴片进度失败：${errorText(error)}`,
				view,
				options,
				boardKey,
				boardName,
				overridesSaved: this.overridesSaved,
				placedSaved: false,
				preferencesSaved: this.preferencesSaved,
			};
		}
	}

	private async persistPreferencesAndReply(boardKey: string, generation: number): Promise<RpcReply> {
		if (generation !== this.openGeneration || !this.model || this.model.key !== boardKey || !this.lastView)
			return switchedOrMissing(generation, this.openGeneration);
		const preferences = preferencesFromOptions(this.options);
		const meta: BoardMeta = {
			titleVersion: this.options.titleVersion,
			titleDate: this.options.titleDate,
		};
		const view = this.lastView;
		const options = this.options;
		const boardName = this.model.name;
		try {
			await savePreferences(preferences, this.deps.store);
			if (generation !== this.openGeneration || this.model?.key !== boardKey)
				return switchedOrMissing(generation, this.openGeneration);
			await saveBoardMeta(boardKey, meta, this.deps.store);
			if (generation !== this.openGeneration || this.model?.key !== boardKey)
				return switchedOrMissing(generation, this.openGeneration);
			this.preferencesSaved = true;
			return this.okReply(generation);
		}
		catch (error) {
			if (generation !== this.openGeneration || this.model?.key !== boardKey)
				return switchedOrMissing(generation, this.openGeneration);
			this.preferencesSaved = false;
			return {
				ok: false,
				code: 'STORAGE_FAILED',
				failedOp: 'preferences',
				error: `保存视图选项失败：${errorText(error)}`,
				view,
				options,
				boardKey,
				boardName,
				overridesSaved: this.overridesSaved,
				placedSaved: this.placedSaved,
				preferencesSaved: false,
			};
		}
	}

	private rebuildView(): void {
		if (!this.model)
			return;
		this.lastView = renderSheet(this.model, this.options, this.overrides, this.placed, this.today());
	}

	private today(): string {
		return formatSheetDate((this.deps.now ?? (() => new Date()))());
	}

	private okReply(generation: number): RpcReply {
		if (generation !== this.openGeneration || !this.model || !this.lastView)
			return switchedOrMissing(generation, this.openGeneration);
		return {
			ok: true,
			view: this.lastView,
			options: this.options,
			boardKey: this.model.key,
			boardName: this.model.name,
			sessionGeneration: generation,
			overridesSaved: this.overridesSaved,
			placedSaved: this.placedSaved,
			preferencesSaved: this.preferencesSaved,
		};
	}

	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const generation = this.openGeneration;
		const run = this.chain.then(async () => {
			if (generation !== this.openGeneration)
				throw Object.assign(new Error('PCB 已切换，请重新握手获取当前视图'), { code: 'NO_BOARD' as const });
			return fn();
		});
		this.chain = run.then(() => undefined, () => undefined);
		return run.then(value => value, error => Promise.resolve(fail(error) as T));
	}
}

function pruneBoardState(
	overrides: Record<string, PartOverride>,
	placed: ReadonlySet<string>,
	board: BoardModel,
): { overrides: Record<string, PartOverride>; placed: Set<string>; overridesChanged: boolean; placedChanged: boolean } {
	const alive = new Set(board.components.map(component => component.id));
	const nextOverrides: Record<string, PartOverride> = {};
	for (const [id, value] of Object.entries(overrides)) {
		if (alive.has(id))
			nextOverrides[id] = value;
	}
	const nextPlaced = new Set([...placed].filter(id => alive.has(id)));
	return {
		overrides: nextOverrides,
		placed: nextPlaced,
		overridesChanged: !sameOverrides(overrides, nextOverrides),
		placedChanged: !sameIds(placed, nextPlaced),
	};
}

function sameOverrides(left: Record<string, PartOverride>, right: Record<string, PartOverride>): boolean {
	const leftKeys = Object.keys(left).sort();
	const rightKeys = Object.keys(right).sort();
	if (leftKeys.length !== rightKeys.length)
		return false;
	for (let index = 0; index < leftKeys.length; index++) {
		if (leftKeys[index] !== rightKeys[index])
			return false;
		const id = leftKeys[index] ?? '';
		if (JSON.stringify(normalizeOverride(left[id] ?? {}) ?? {}) !== JSON.stringify(normalizeOverride(right[id] ?? {}) ?? {}))
			return false;
	}
	return true;
}

function sameIds(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
	if (left.size !== right.size)
		return false;
	for (const id of left) {
		if (!right.has(id))
			return false;
	}
	return true;
}

function switchedOrMissing(started: number, current: number): RpcReply {
	return {
		ok: false,
		code: 'NO_BOARD',
		error: started !== current
			? 'PCB 已切换，请重新握手获取当前视图'
			: '主线程尚未加载 PCB。请从菜单重新打开「生成贴片元件值图」。',
	};
}

function fail(error: unknown): RpcReply {
	const code = (error as { code?: string } | null)?.code;
	const mapped = code === 'INVALID_REQUEST'
		|| code === 'NO_BOARD'
		|| code === 'SAVE_FAILED'
		|| code === 'STORAGE_FAILED'
		|| code === 'INTERNAL'
		? code
		: 'INTERNAL';
	return {
		ok: false,
		code: mapped,
		error: errorText(error),
	};
}

function pngBlob(bytes: Uint8Array): Blob {
	const copy = new ArrayBuffer(bytes.byteLength);
	new Uint8Array(copy).set(bytes);
	return new Blob([copy], { type: 'image/png' });
}

function decodeB64(b64: string): Uint8Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++)
		bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function cloneOverrides(overrides: Record<string, PartOverride>): Record<string, PartOverride> {
	const out: Record<string, PartOverride> = {};
	for (const [id, value] of Object.entries(overrides))
		out[id] = { ...value };
	return out;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
