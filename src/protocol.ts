import type { LabelMode, PartOverride, QuarterTurn, RenderOptions, SheetView, Side } from './model';

/** 扩展私有 MessageBus RPC 主题。主线程注册，IFrame 调用。 */
export const RPC_TOPIC = 'pcba-value-map.rpc';

export const FRAME_ID = 'pcba-value-map';

type SessionRequest<T> = T & { sessionGeneration: number };

export type ClientRequest
	= | { op: 'handshake' }
		| SessionRequest<{ op: 'setOptions'; options: Partial<RenderOptions> }>
		| SessionRequest<{ op: 'setOverride'; id: string; text?: string; dnp?: boolean }>
		| SessionRequest<{ op: 'clearOverride'; id: string }>
		| SessionRequest<{ op: 'resetOverrides' }>
		| SessionRequest<{ op: 'retrySaveOverrides' }>
		| SessionRequest<{ op: 'setPlaced'; ids: string[]; placed: boolean }>
		| SessionRequest<{ op: 'retrySavePlaced' }>
		| SessionRequest<{ op: 'export'; kind: 'svg' | 'png'; filename?: string; b64?: string }>;

export type RpcErrorCode
	= | 'NO_BOARD'
		| 'INVALID_REQUEST'
		| 'SAVE_FAILED'
		| 'STORAGE_FAILED'
		| 'INTERNAL';

export interface RpcOk {
	ok: true;
	view: SheetView;
	options: RenderOptions;
	boardKey: string;
	boardName: string;
	sessionGeneration: number;
	/** 手工修改是否已写入 sys_Storage；导出不走此字段。 */
	overridesSaved: boolean;
	/** 贴片进度是否已写入 sys_Storage。 */
	placedSaved: boolean;
	exportResult?: {
		kind: 'svg' | 'png';
		filename: string;
		/** saveFile 返回 Promise<void>，只能确认已发起保存请求。 */
		outcome: 'save-requested';
	};
}

export interface RpcErr {
	ok: false;
	error: string;
	code: RpcErrorCode;
	/** 可恢复错误（如存储失败）时附带当前视图，便于界面刷新后提示重试。 */
	view?: SheetView;
	options?: RenderOptions;
	boardKey?: string;
	boardName?: string;
	overridesSaved?: boolean;
	placedSaved?: boolean;
	failedOp?: 'overrides' | 'placed' | 'export';
}

export type RpcReply = RpcOk | RpcErr;

export function isSide(value: unknown): value is Side {
	return value === 'top' || value === 'bottom' || value === 'both';
}

export function isMode(value: unknown): value is LabelMode {
	return value === 'production'
		|| value === 'value'
		|| value === 'name'
		|| value === 'mpn'
		|| value === 'supplier'
		|| value === 'footprint';
}

export function parseClientRequest(raw: unknown): ClientRequest {
	if (!raw || typeof raw !== 'object')
		throw invalid('请求不是对象');
	const message = raw as Record<string, unknown>;
	const op = message.op;
	if (op === 'handshake')
		return { op: 'handshake' };
	const sessionGeneration = parseSessionGeneration(message.sessionGeneration);
	if (op === 'setOptions')
		return { op: 'setOptions', sessionGeneration, options: parseOptionsPatch(message.options) };
	if (op === 'setOverride') {
		const id = requiredString(message.id, 'id');
		const next: { op: 'setOverride'; sessionGeneration: number; id: string; text?: string; dnp?: boolean } = { op: 'setOverride', sessionGeneration, id };
		if ('text' in message) {
			if (typeof message.text !== 'string')
				throw invalid('setOverride.text 必须是字符串');
			next.text = message.text;
		}
		if ('dnp' in message) {
			if (typeof message.dnp !== 'boolean')
				throw invalid('setOverride.dnp 必须是布尔值');
			next.dnp = message.dnp;
		}
		return next;
	}
	if (op === 'clearOverride')
		return { op: 'clearOverride', sessionGeneration, id: requiredString(message.id, 'id') };
	if (op === 'resetOverrides')
		return { op: 'resetOverrides', sessionGeneration };
	if (op === 'retrySaveOverrides')
		return { op: 'retrySaveOverrides', sessionGeneration };
	if (op === 'setPlaced')
		return { op: 'setPlaced', sessionGeneration, ids: parseIdList(message.ids), placed: requiredBoolean(message.placed, 'setPlaced.placed') };
	if (op === 'retrySavePlaced')
		return { op: 'retrySavePlaced', sessionGeneration };
	if (op === 'export') {
		const kind = message.kind;
		if (kind !== 'svg' && kind !== 'png')
			throw invalid('export.kind 必须是 svg 或 png');
		if (message.filename !== undefined && (typeof message.filename !== 'string' || !message.filename.trim()))
			throw invalid('export.filename 必须是非空字符串');
		if (message.b64 !== undefined && typeof message.b64 !== 'string')
			throw invalid('export.b64 必须是字符串');
		if (kind === 'png' && typeof message.b64 !== 'string')
			throw invalid('导出 PNG 需要 b64 字段');
		return {
			op: 'export',
			sessionGeneration,
			kind,
			filename: typeof message.filename === 'string' ? message.filename : undefined,
			b64: typeof message.b64 === 'string' ? message.b64 : undefined,
		};
	}
	throw invalid(`未知操作：${String(op)}`);
}

function parseSessionGeneration(value: unknown): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
		throw invalid('sessionGeneration 必须是正安全整数；请重新握手');
	return value;
}

function parseOptionsPatch(value: unknown): Partial<RenderOptions> {
	if (!value || typeof value !== 'object')
		throw invalid('options 必须是对象');
	const patch = value as Record<string, unknown>;
	const next: Partial<RenderOptions> = {};
	if ('side' in patch) {
		if (!isSide(patch.side))
			throw invalid('options.side 非法');
		next.side = patch.side;
	}
	if ('mode' in patch) {
		if (!isMode(patch.mode))
			throw invalid('options.mode 非法');
		next.mode = patch.mode;
	}
	if ('markDnp' in patch) {
		if (typeof patch.markDnp !== 'boolean')
			throw invalid('options.markDnp 必须是布尔值');
		next.markDnp = patch.markDnp;
	}
	if ('showDesignator' in patch) {
		if (typeof patch.showDesignator !== 'boolean')
			throw invalid('options.showDesignator 必须是布尔值');
		next.showDesignator = patch.showDesignator;
	}
	if ('appendRating' in patch) {
		if (typeof patch.appendRating !== 'boolean')
			throw invalid('options.appendRating 必须是布尔值');
		next.appendRating = patch.appendRating;
	}
	if ('showNote' in patch) {
		if (typeof patch.showNote !== 'boolean')
			throw invalid('options.showNote 必须是布尔值');
		next.showNote = patch.showNote;
	}
	if ('minFont' in patch) {
		if (typeof patch.minFont !== 'number' || !Number.isFinite(patch.minFont))
			throw invalid('options.minFont 必须是有限数字');
		next.minFont = Math.min(18, Math.max(8, patch.minFont));
	}
	if ('mirrorBottom' in patch) {
		if (typeof patch.mirrorBottom !== 'boolean')
			throw invalid('options.mirrorBottom 必须是布尔值');
		next.mirrorBottom = patch.mirrorBottom;
	}
	if ('rotation' in patch) {
		if (!isQuarterTurn(patch.rotation))
			throw invalid('options.rotation 必须是 0、90、180 或 270');
		next.rotation = patch.rotation;
	}
	if ('hiddenPrefixes' in patch)
		next.hiddenPrefixes = parsePrefixes(patch.hiddenPrefixes);
	return next;
}

function isQuarterTurn(value: unknown): value is QuarterTurn {
	return value === 0 || value === 90 || value === 180 || value === 270;
}

function parsePrefixes(value: unknown): string[] {
	if (!Array.isArray(value))
		throw invalid('options.hiddenPrefixes 必须是字符串数组');
	const prefixes: string[] = [];
	for (const item of value) {
		if (typeof item !== 'string' || !/^[a-z]+$/i.test(item))
			throw invalid('options.hiddenPrefixes 的每一项必须是位号字母前缀');
		const prefix = item.toUpperCase();
		if (!prefixes.includes(prefix))
			prefixes.push(prefix);
	}
	return prefixes;
}

function parseIdList(value: unknown): string[] {
	if (!Array.isArray(value) || value.length === 0)
		throw invalid('setPlaced.ids 必须是非空数组');
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item !== 'string' || !item)
			throw invalid('setPlaced.ids 必须是非空字符串');
		if (seen.has(item))
			throw invalid(`setPlaced.ids 重复：${item}`);
		seen.add(item);
		ids.push(item);
	}
	return ids;
}

function requiredBoolean(value: unknown, field: string): boolean {
	if (typeof value !== 'boolean')
		throw invalid(`${field} 必须是布尔值`);
	return value;
}

export function parseOverrides(value: unknown): Record<string, PartOverride> {
	if (value == null)
		return {};
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('手工修改缓存格式无效：需要对象');
	const out: Record<string, PartOverride> = {};
	for (const [id, item] of Object.entries(value as Record<string, unknown>)) {
		if (!id)
			continue;
		if (!item || typeof item !== 'object' || Array.isArray(item))
			throw new Error(`手工修改缓存格式无效：${id}`);
		const record = item as Record<string, unknown>;
		const next: PartOverride = {};
		if ('text' in record) {
			if (typeof record.text !== 'string')
				throw new Error(`手工修改缓存格式无效：${id}.text`);
			next.text = record.text;
		}
		if ('dnp' in record) {
			if (typeof record.dnp !== 'boolean')
				throw new Error(`手工修改缓存格式无效：${id}.dnp`);
			next.dnp = record.dnp;
		}
		out[id] = next;
	}
	return out;
}

function requiredString(value: unknown, field: string): string {
	if (typeof value !== 'string' || !value)
		throw invalid(`${field} 必须是非空字符串`);
	return value;
}

function invalid(message: string): Error {
	const error = new Error(message);
	(error as Error & { code: RpcErrorCode }).code = 'INVALID_REQUEST';
	return error;
}
