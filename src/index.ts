import type { BoardModel, LabelMode, PartOverride, RenderOptions, SheetView, Side } from './model';
import { collectBoard } from './collect';
import { defaultOptions, renderSheet } from './render';

const CHANNEL = 'pcba-value-map-v1';
const FRAME_ID = 'pcba-value-map';
const FALLBACK_TIMER = 'pcba-value-map-fallback';

let channel: BroadcastChannel | null = null;
let model: BoardModel | null = null;
let options: RenderOptions = defaultOptions();
let overrides: Record<string, PartOverride> = {};
let lastView: SheetView | null = null;
let frameReady = false;

export function activate(): void {}

/** PCB 菜单：生成贴片元件值图。不改板子，只读器件值和位置。 */
export async function openValueMap(): Promise<void> {
	try {
		eda.sys_ToastMessage.showMessage('正在读取每个元件的值和位置…', ESYS_ToastMessageType.INFO);
		const board = await collectBoard();
		if (!board) {
			eda.sys_Dialog.showInformationMessage('请先打开一块 PCB，再生成贴片元件值图。', '贴片元件值图');
			return;
		}
		model = board;
		overrides = loadOverrides(board.key);
		options = defaultOptions();
		const bottoms = board.components.filter(component => component.layer === 2).length;
		if (bottoms === board.components.length && bottoms > 0)
			options.side = 'bottom';
		frameReady = false;
		ensureChannel();
		publish();
		const opened = await eda.sys_IFrame.openIFrame('/iframe/index.html', 1200, 820, FRAME_ID, {
			title: '贴片元件值图',
			maximizeButton: true,
			minimizeButton: true,
			grayscaleMask: false,
		});
		if (!opened) {
			await saveSvg();
			return;
		}
		armFallbackTimer();
		const summary = lastView?.summary;
		eda.sys_ToastMessage.showMessage(
			`已读取 ${board.components.length} 个元件（顶层 ${summary?.top ?? 0}，底层 ${summary?.bottom ?? 0}）`,
			ESYS_ToastMessageType.SUCCESS,
		);
	}
	catch (error) {
		clearFallbackTimer();
		const message = error instanceof Error ? error.message : String(error);
		eda.sys_Dialog.showInformationMessage(`生成失败：${message}`, '贴片元件值图');
	}
}

function armFallbackTimer(): void {
	clearFallbackTimer();
	eda.sys_Timer.setTimeoutTimer(FALLBACK_TIMER, 3000, () => {
		if (!frameReady)
			void saveSvg();
	}, null);
}

function clearFallbackTimer(): void {
	try {
		eda.sys_Timer.clearTimeoutTimer(FALLBACK_TIMER);
	}
	catch {
		// 扩展环境没有 window.clearTimeout，统一走 sys_Timer。
	}
}

function ensureChannel(): void {
	if (channel)
		return;
	try {
		if (typeof BroadcastChannel === 'undefined')
			return;
		channel = new BroadcastChannel(CHANNEL);
		channel.onmessage = (event: MessageEvent) => {
			void onFrameMessage(event.data);
		};
	}
	catch {
		channel = null;
	}
}

function publish(): void {
	if (!model)
		return;
	lastView = renderSheet(model, options, overrides);
	const packet = { type: 'view', view: lastView, options };
	channel?.postMessage(packet);
	writeStorage('pcba-value-map-view', packet);
	writeStorage(`pcba-value-map:${model.key}`, overrides);
}

async function onFrameMessage(data: unknown): Promise<void> {
	if (!data || typeof data !== 'object')
		return;
	const message = data as Record<string, unknown>;
	if (message.type === 'ready') {
		frameReady = true;
		clearFallbackTimer();
		publish();
		return;
	}
	if (message.type === 'options') {
		frameReady = true;
		clearFallbackTimer();
		applyOptions(message.options);
		publish();
		return;
	}
	if (message.type === 'override') {
		frameReady = true;
		const id = typeof message.id === 'string' ? message.id : '';
		if (!id)
			return;
		if (message.clear === true) {
			delete overrides[id];
		}
		else {
			const next: PartOverride = {};
			if (typeof message.text === 'string')
				next.text = message.text;
			if (typeof message.dnp === 'boolean')
				next.dnp = message.dnp;
			overrides[id] = next;
		}
		publish();
		return;
	}
	if (message.type === 'reset') {
		overrides = {};
		publish();
		return;
	}
	if (message.type === 'export')
		await exportFromFrame(message);
}

function applyOptions(value: unknown): void {
	if (!value || typeof value !== 'object')
		return;
	const patch = value as Partial<RenderOptions>;
	const next = { ...options };
	if (isSide(patch.side))
		next.side = patch.side;
	if (isMode(patch.mode))
		next.mode = patch.mode;
	if (typeof patch.markDnp === 'boolean')
		next.markDnp = patch.markDnp;
	if (typeof patch.showDesignator === 'boolean')
		next.showDesignator = patch.showDesignator;
	if (typeof patch.appendRating === 'boolean')
		next.appendRating = patch.appendRating;
	if (typeof patch.showNote === 'boolean')
		next.showNote = patch.showNote;
	if (typeof patch.minFont === 'number' && Number.isFinite(patch.minFont))
		next.minFont = Math.min(18, Math.max(8, patch.minFont));
	options = next;
}

async function exportFromFrame(message: Record<string, unknown>): Promise<void> {
	try {
		const filename = typeof message.filename === 'string' ? message.filename : `${lastView?.filename ?? '贴片元件值'}.svg`;
		if (message.kind === 'png' && typeof message.b64 === 'string') {
			await eda.sys_FileSystem.saveFile(b64ToBlob(message.b64, 'image/png'), filename);
		}
		else if (typeof message.textBody === 'string') {
			await eda.sys_FileSystem.saveFile(new Blob([message.textBody], { type: 'image/svg+xml' }), filename);
		}
		else {
			await saveSvg();
			return;
		}
		channel?.postMessage({ type: 'saved' });
		eda.sys_ToastMessage.showMessage(`已导出 ${filename}`, ESYS_ToastMessageType.SUCCESS);
	}
	catch (error) {
		const text = error instanceof Error ? error.message : String(error);
		channel?.postMessage({ type: 'save-failed' });
		eda.sys_Dialog.showInformationMessage(`导出失败：${text}`, '贴片元件值图');
	}
}

async function saveSvg(): Promise<void> {
	if (!lastView)
		return;
	const filename = `${lastView.filename}.svg`;
	await eda.sys_FileSystem.saveFile(new Blob([lastView.svg], { type: 'image/svg+xml' }), filename);
	eda.sys_ToastMessage.showMessage(`预览窗口没连上，已直接导出 ${filename}`, ESYS_ToastMessageType.WARNING);
}

function loadOverrides(key: string): Record<string, PartOverride> {
	const raw = readStorage(`pcba-value-map:${key}`);
	if (!raw || typeof raw !== 'object')
		return {};
	return raw as Record<string, PartOverride>;
}

function readStorage(key: string): unknown {
	try {
		const storage = globalThis.localStorage;
		if (!storage)
			return null;
		const text = storage.getItem(key);
		return text ? JSON.parse(text) : null;
	}
	catch {
		return null;
	}
}

function writeStorage(key: string, value: unknown): void {
	try {
		globalThis.localStorage?.setItem(key, JSON.stringify(value));
	}
	catch {
		// 预览数据写不进本地存储时，仍然走 BroadcastChannel。
	}
}

function b64ToBlob(b64: string, mime: string): Blob {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++)
		bytes[i] = binary.charCodeAt(i);
	return new Blob([bytes], { type: mime });
}

function isSide(value: unknown): value is Side {
	return value === 'top' || value === 'bottom' || value === 'both';
}

function isMode(value: unknown): value is LabelMode {
	return value === 'production' || value === 'value' || value === 'name' || value === 'mpn' || value === 'supplier' || value === 'footprint';
}
