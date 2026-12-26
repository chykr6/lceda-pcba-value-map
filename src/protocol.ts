import type { BoardMeta, LabelMode, PartOverride, PngScale, QuarterTurn, RenderOptions, SheetView, Side, ViewPreferences } from './model';
import { assertLabelFont, assertOffsetMil, isLabelTurn } from './label-adjust';
import { isPngScale } from './png';

/** 扩展私有 MessageBus RPC 主题。主线程注册，IFrame 调用。 */
export const RPC_TOPIC = 'pcba-value-map.rpc';

export const FRAME_ID = 'pcba-value-map';

type SessionRequest<T> = T & { sessionGeneration: number };

export type ClientRequest
	= | { op: 'handshake' }
		| SessionRequest<{ op: 'setOptions'; options: Partial<RenderOptions> }>
		| SessionRequest<{ op: 'setOverride'; id: string; text?: string; dnp?: boolean; labelRotation?: 0 | 90 | null; offsetX?: number; offsetY?: number; fontSize?: number | null }>
		| SessionRequest<{ op: 'clearOverride'; id: string }>
		| SessionRequest<{ op: 'clearLayout'; id: string }>
		| SessionRequest<{ op: 'resetOverrides' }>
		| SessionRequest<{ op: 'retrySaveOverrides' }>
		| SessionRequest<{ op: 'batchOverride'; by: 'value' | 'footprint'; key: string; scope: 'current-side' | 'board'; includeHidden: boolean; text?: string; dnp?: boolean }>
		| SessionRequest<{ op: 'clearBatch'; by: 'value' | 'footprint'; key: string; scope: 'current-side' | 'board'; includeHidden: boolean }>
		| SessionRequest<{ op: 'setPlaced'; ids: string[]; placed: boolean }>
		| SessionRequest<{ op: 'retrySavePlaced' }>
		| SessionRequest<{ op: 'retrySavePreferences' }>
		| SessionRequest<{ op: 'reloadBoard' }>
		| SessionRequest<{ op: 'export'; kind: 'svg' | 'png'; filename?: string; b64?: string; pngScale?: PngScale }>;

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
	/** 全局视图偏好和当前板标题是否已写入 sys_Storage。 */
	preferencesSaved: boolean;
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
	preferencesSaved?: boolean;
	failedOp?: 'overrides' | 'placed' | 'preferences' | 'export' | 'reload';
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
	if (op === 'setOverride')
		return parseSetOverride(message, sessionGeneration);
	if (op === 'clearOverride')
		return { op: 'clearOverride', sessionGeneration, id: requiredString(message.id, 'id') };
	if (op === 'clearLayout')
		return { op: 'clearLayout', sessionGeneration, id: requiredString(message.id, 'id') };
	if (op === 'resetOverrides')
		return { op: 'resetOverrides', sessionGeneration };
	if (op === 'retrySaveOverrides')
		return { op: 'retrySaveOverrides', sessionGeneration };
	if (op === 'batchOverride' || op === 'clearBatch')
		return parseBatch(op, message, sessionGeneration);
	if (op === 'setPlaced')
		return { op: 'setPlaced', sessionGeneration, ids: parseIdList(message.ids), placed: requiredBoolean(message.placed, 'setPlaced.placed') };
	if (op === 'retrySavePlaced')
		return { op: 'retrySavePlaced', sessionGeneration };
	if (op === 'retrySavePreferences')
		return { op: 'retrySavePreferences', sessionGeneration };
	if (op === 'reloadBoard')
		return { op: 'reloadBoard', sessionGeneration };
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
		let pngScale: PngScale | undefined;
		if ('pngScale' in message && message.pngScale !== undefined) {
			if (!isPngScale(message.pngScale))
				throw invalid('export.pngScale 只支持 2 或 3');
			pngScale = message.pngScale;
		}
		return {
			op: 'export',
			sessionGeneration,
			kind,
			filename: typeof message.filename === 'string' ? message.filename : undefined,
			b64: typeof message.b64 === 'string' ? message.b64 : undefined,
			pngScale,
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
	if ('color' in patch)
		next.color = requiredBoolean(patch.color, 'options.color');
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
	if ('pngScale' in patch) {
		if (!isPngScale(patch.pngScale))
			throw invalid('options.pngScale 只支持 2 或 3');
		next.pngScale = patch.pngScale;
	}
	if ('showTitle' in patch) {
		if (typeof patch.showTitle !== 'boolean')
			throw invalid('options.showTitle 必须是布尔值');
		next.showTitle = patch.showTitle;
	}
	if ('titleVersion' in patch)
		next.titleVersion = parseTitleVersion(patch.titleVersion);
	if ('titleDate' in patch)
		next.titleDate = parseTitleDate(patch.titleDate);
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
		if ('labelRotation' in record) {
			if (!isLabelTurn(record.labelRotation))
				throw new Error(`手工修改缓存格式无效：${id}.labelRotation`);
			next.labelRotation = record.labelRotation;
		}
		if ('offsetX' in record)
			next.offsetX = parseStoredOffset(record.offsetX, `${id}.offsetX`);
		if ('offsetY' in record)
			next.offsetY = parseStoredOffset(record.offsetY, `${id}.offsetY`);
		if ('fontSize' in record)
			next.fontSize = parseStoredFont(record.fontSize, `${id}.fontSize`);
		out[id] = next;
	}
	return out;
}

export function parseStoredPreferences(value: unknown): ViewPreferences | null {
	if (value == null)
		return null;
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('视图选项缓存格式无效：需要对象');
	const record = value as Record<string, unknown>;
	const required = ['side', 'mode', 'markDnp', 'showDesignator', 'appendRating', 'showNote', 'minFont', 'mirrorBottom', 'rotation', 'hiddenPrefixes', 'pngScale', 'showTitle'];
	for (const field of required) {
		if (!(field in record))
			throw new Error(`视图选项缓存格式无效：缺少 ${field}`);
	}
	if (typeof record.minFont === 'number' && (record.minFont < 8 || record.minFont > 18))
		throw new Error('视图选项缓存格式无效：minFont 超出 8 到 18');
	try {
		const patch = parseOptionsPatch(record);
		return {
			side: requiredPatch(patch.side, 'side'),
			mode: requiredPatch(patch.mode, 'mode'),
			// 旧版本未存储颜色选项，沿用新版默认黑白图。
			color: patch.color ?? false,
			markDnp: requiredPatch(patch.markDnp, 'markDnp'),
			showDesignator: requiredPatch(patch.showDesignator, 'showDesignator'),
			appendRating: requiredPatch(patch.appendRating, 'appendRating'),
			showNote: requiredPatch(patch.showNote, 'showNote'),
			minFont: requiredPatch(patch.minFont, 'minFont'),
			mirrorBottom: requiredPatch(patch.mirrorBottom, 'mirrorBottom'),
			rotation: requiredPatch(patch.rotation, 'rotation'),
			hiddenPrefixes: requiredPatch(patch.hiddenPrefixes, 'hiddenPrefixes'),
			pngScale: requiredPatch(patch.pngScale, 'pngScale'),
			showTitle: requiredPatch(patch.showTitle, 'showTitle'),
		};
	}
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`视图选项缓存格式无效：${message}`);
	}
}

export function parseStoredBoardMeta(value: unknown): BoardMeta {
	if (value == null)
		return { titleVersion: '', titleDate: '' };
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('标题栏缓存格式无效：需要对象');
	const record = value as Record<string, unknown>;
	if (!('titleVersion' in record) || !('titleDate' in record))
		throw new Error('标题栏缓存格式无效：缺少 titleVersion 或 titleDate');
	try {
		return {
			titleVersion: parseTitleVersion(record.titleVersion),
			titleDate: parseTitleDate(record.titleDate),
		};
	}
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`标题栏缓存格式无效：${message}`);
	}
}

export function preferencesFromOptions(options: RenderOptions): ViewPreferences {
	return {
		side: options.side,
		mode: options.mode,
		color: options.color,
		markDnp: options.markDnp,
		showDesignator: options.showDesignator,
		appendRating: options.appendRating,
		showNote: options.showNote,
		minFont: options.minFont,
		mirrorBottom: options.mirrorBottom,
		rotation: options.rotation,
		hiddenPrefixes: [...options.hiddenPrefixes],
		pngScale: options.pngScale,
		showTitle: options.showTitle,
	};
}

export function formatSheetDate(date: Date): string {
	if (Number.isNaN(date.getTime()))
		throw new Error('标题日期无效');
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	return `${date.getFullYear()}-${month}-${day}`;
}

function parseSetOverride(message: Record<string, unknown>, sessionGeneration: number): ClientRequest {
	const id = requiredString(message.id, 'id');
	const next: Extract<ClientRequest, { op: 'setOverride' }> = { op: 'setOverride', sessionGeneration, id };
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
	if ('labelRotation' in message) {
		if (message.labelRotation !== null && !isLabelTurn(message.labelRotation))
			throw invalid('setOverride.labelRotation 必须是 0、90 或 null');
		next.labelRotation = message.labelRotation;
	}
	if ('offsetX' in message)
		next.offsetX = parseRequestOffset(message.offsetX, 'setOverride.offsetX');
	if ('offsetY' in message)
		next.offsetY = parseRequestOffset(message.offsetY, 'setOverride.offsetY');
	if ('fontSize' in message) {
		if (message.fontSize === null) {
			next.fontSize = null;
		}
		else if (typeof message.fontSize !== 'number') {
			throw invalid('setOverride.fontSize 必须是数字或 null');
		}
		else {
			try {
				next.fontSize = assertLabelFont(message.fontSize);
			}
			catch (error) {
				throw invalid(error instanceof Error ? error.message : String(error));
			}
		}
	}
	return next;
}

function parseBatch(op: 'batchOverride' | 'clearBatch', message: Record<string, unknown>, sessionGeneration: number): ClientRequest {
	const by = message.by;
	if (by !== 'value' && by !== 'footprint')
		throw invalid(`${op}.by 必须是 value 或 footprint`);
	const scope = message.scope;
	if (scope !== 'current-side' && scope !== 'board')
		throw invalid(`${op}.scope 必须是 current-side 或 board`);
	if (typeof message.includeHidden !== 'boolean')
		throw invalid(`${op}.includeHidden 必须是布尔值`);
	const key = requiredString(message.key, `${op}.key`);
	if (op === 'clearBatch')
		return { op, sessionGeneration, by, key, scope, includeHidden: message.includeHidden };
	const next: Extract<ClientRequest, { op: 'batchOverride' }> = {
		op,
		sessionGeneration,
		by,
		key,
		scope,
		includeHidden: message.includeHidden,
	};
	if ('text' in message) {
		if (typeof message.text !== 'string')
			throw invalid('batchOverride.text 必须是字符串');
		next.text = message.text;
	}
	if ('dnp' in message) {
		if (typeof message.dnp !== 'boolean')
			throw invalid('batchOverride.dnp 必须是布尔值');
		next.dnp = message.dnp;
	}
	if (next.text === undefined && next.dnp === undefined)
		throw invalid('batchOverride 需要 text 或 dnp');
	return next;
}

function parseRequestOffset(value: unknown, field: string): number {
	if (typeof value !== 'number')
		throw invalid(`${field} 必须是数字`);
	try {
		return assertOffsetMil(value, field);
	}
	catch (error) {
		throw invalid(error instanceof Error ? error.message : String(error));
	}
}

function parseStoredOffset(value: unknown, field: string): number {
	if (typeof value !== 'number')
		throw new Error(`手工修改缓存格式无效：${field}`);
	try {
		return assertOffsetMil(value, field);
	}
	catch (error) {
		throw new Error(`手工修改缓存格式无效：${error instanceof Error ? error.message : String(error)}`);
	}
}

function parseStoredFont(value: unknown, field: string): number {
	if (typeof value !== 'number')
		throw new Error(`手工修改缓存格式无效：${field}`);
	try {
		return assertLabelFont(value);
	}
	catch (error) {
		throw new Error(`手工修改缓存格式无效：${error instanceof Error ? error.message : String(error)}`);
	}
}

function parseTitleVersion(value: unknown): string {
	if (typeof value !== 'string')
		throw invalid('options.titleVersion 必须是字符串');
	if (value.length > 80)
		throw invalid('options.titleVersion 不能超过 80 个字符');
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 32 || code === 127)
			throw invalid('options.titleVersion 不能包含控制字符');
	}
	return value;
}

function parseTitleDate(value: unknown): string {
	if (typeof value !== 'string')
		throw invalid('options.titleDate 必须是字符串');
	if (!value)
		return '';
	if (!isSheetDate(value))
		throw invalid('options.titleDate 必须是 YYYY-MM-DD 或空字符串');
	return value;
}

function isSheetDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
		return false;
	const [year, month, day] = value.split('-').map(Number);
	if (!year || !month || !day)
		return false;
	const utc = new Date(Date.UTC(year, month - 1, day));
	return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}

function requiredPatch<T>(value: T | undefined, field: string): T {
	if (value === undefined)
		throw new Error(`缺少 ${field}`);
	return value;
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
