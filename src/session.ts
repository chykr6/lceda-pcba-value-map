import type { BoardModel, PartOverride, RenderOptions, SheetView } from './model';
import type { ClientRequest, RpcReply } from './protocol';
import type { LegacyLocalStore, OverrideStore } from './storage';
import { parseClientRequest } from './protocol';
import { defaultOptions, renderSheet } from './render';
import { loadOverridesForBoard, loadPlacedForBoard, saveOverridesForBoard, savePlacedForBoard } from './storage';

export interface SaveFileFn {
	(blob: Blob, filename: string): Promise<void>;
}

export interface SessionDeps {
	store: OverrideStore;
	legacy?: LegacyLocalStore | null;
	saveFile: SaveFileFn;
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
			const loaded = await loadOverridesForBoard(board.key, this.deps.store, this.deps.legacy ?? null);
			if (generation !== this.openGeneration)
				throw new Error('打开 PCB 被更新的打开请求抢占');
			const placedIds = await loadPlacedForBoard(board.key, this.deps.store);
			if (generation !== this.openGeneration)
				throw new Error('打开 PCB 被更新的打开请求抢占');

			const options = defaultOptions();
			const bottoms = board.components.filter(component => component.layer === 2).length;
			if (bottoms === board.components.length && bottoms > 0)
				options.side = 'bottom';
			const placed = new Set(placedIds);
			const view = renderSheet(board, options, loaded.overrides, placed);
			if (generation !== this.openGeneration)
				throw new Error('打开 PCB 被更新的打开请求抢占');

			this.model = board;
			this.options = options;
			this.overrides = loaded.overrides;
			this.placed = placed;
			this.overridesSaved = true;
			this.placedSaved = true;
			this.lastView = view;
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
				return this.okReply(generation);
			case 'setOverride': {
				const next: PartOverride = { ...(this.overrides[request.id] ?? {}) };
				if (request.text !== undefined)
					next.text = request.text;
				if (request.dnp !== undefined)
					next.dnp = request.dnp;
				this.overrides[request.id] = next;
				this.rebuildView();
				return await this.persistAndReply(board.key, generation);
			}
			case 'clearOverride':
				delete this.overrides[request.id];
				this.rebuildView();
				return await this.persistAndReply(board.key, generation);
			case 'resetOverrides':
				this.overrides = {};
				this.rebuildView();
				return await this.persistAndReply(board.key, generation);
			case 'retrySaveOverrides':
				return await this.persistAndReply(board.key, generation);
			case 'setPlaced': {
				const known = new Set(board.components.map(component => component.id));
				for (const id of request.ids) {
					if (!known.has(id)) {
						return {
							ok: false,
							code: 'INVALID_REQUEST',
							error: `板上没有元件 ${id}`,
						};
					}
				}
				for (const id of request.ids) {
					if (request.placed)
						this.placed.add(id);
					else
						this.placed.delete(id);
				}
				this.rebuildView();
				return await this.persistPlacedAndReply(board.key, generation);
			}
			case 'retrySavePlaced':
				return await this.persistPlacedAndReply(board.key, generation);
			case 'export':
				return await this.exportSheet(request.kind, request.filename, request.b64, generation);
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

	private async exportSheet(
		kind: 'svg' | 'png',
		filename: string | undefined,
		b64: string | undefined,
		generation: number,
	): Promise<RpcReply> {
		if (!this.lastView || !this.model)
			return switchedOrMissing(generation, this.openGeneration);
		const name = (filename && filename.trim()) || `${this.lastView.filename}.${kind}`;
		const svg = this.lastView.svg;
		try {
			if (kind === 'png') {
				if (!b64)
					return { ok: false, code: 'INVALID_REQUEST', error: '导出 PNG 缺少 b64' };
				await this.deps.saveFile(b64ToBlob(b64, 'image/png'), name);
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
			};
		}
	}

	private rebuildView(): void {
		if (!this.model)
			return;
		this.lastView = renderSheet(this.model, this.options, this.overrides, this.placed);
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

function b64ToBlob(b64: string, mime: string): Blob {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++)
		bytes[i] = binary.charCodeAt(i);
	return new Blob([bytes], { type: mime });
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
