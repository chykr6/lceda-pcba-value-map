import { clearFootprintGeometryCache, collectBoard } from './collect';
import { FRAME_ID, RPC_TOPIC } from './protocol';
import { ValueMapSession } from './session';
import { createHostOverrideStore, createLegacyLocalStore } from './storage';

const session = new ValueMapSession({
	store: createHostOverrideStore(),
	legacy: createLegacyLocalStore(),
	saveFile: (blob, filename) => eda.sys_FileSystem.saveFile(blob, filename),
	collectBoard,
	clearGeometryCache: clearFootprintGeometryCache,
});

let rpcRegistered = false;

export function activate(): void {
	try {
		ensureRpc();
	}
	catch (error) {
		console.error('[pcba-value-map] 激活时注册 RPC 失败：', error);
	}
}

/** PCB 菜单：生成贴片元件值图。不改板子，只读器件值和位置。 */
export async function openValueMap(): Promise<void> {
	try {
		ensureRpc();
		eda.sys_ToastMessage.showMessage('正在读取每个元件的值和位置…', ESYS_ToastMessageType.INFO);
		const board = await collectBoard();
		if (!board) {
			eda.sys_Dialog.showInformationMessage('请先打开一块 PCB，再生成贴片元件值图。', '贴片元件值图');
			return;
		}

		const openedBoard = await session.openBoard(board);
		const view = session.getView();
		const summary = view?.summary;

		const opened = await eda.sys_IFrame.openIFrame('/iframe/index.html', 1200, 820, FRAME_ID, {
			title: '贴片元件值图',
			maximizeButton: true,
			minimizeButton: true,
			grayscaleMask: false,
		});
		if (!opened) {
			eda.sys_Dialog.showInformationMessage(
				'无法打开预览窗口。请检查扩展 IFrame 权限后重试；本扩展不再自动导出 SVG。',
				'贴片元件值图',
			);
			return;
		}

		const migrationNote = openedBoard.migratedFromLegacy ? '（已迁移旧版本地缓存）' : '';
		eda.sys_ToastMessage.showMessage(
			`已读取 ${board.components.length} 个元件（顶层 ${summary?.top ?? 0}，底层 ${summary?.bottom ?? 0}）${migrationNote}`,
			ESYS_ToastMessageType.SUCCESS,
		);
	}
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		eda.sys_Dialog.showInformationMessage(`生成失败：${message}`, '贴片元件值图');
	}
}

function ensureRpc(): void {
	if (rpcRegistered)
		return;
	if (!eda.sys_MessageBus || typeof eda.sys_MessageBus.rpcService !== 'function') {
		throw new Error('当前宿主未提供 eda.sys_MessageBus.rpcService，无法与预览窗口通信');
	}
	eda.sys_MessageBus.createPrivateMessageBus();
	eda.sys_MessageBus.rpcService(RPC_TOPIC, (message: unknown) => session.handleRaw(message));
	rpcRegistered = true;
}
