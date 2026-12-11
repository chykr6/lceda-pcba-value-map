import type { PartView, QuarterTurn, RenderOptions, SheetView, Side } from '../model';
import type { RpcReply } from '../protocol';
import type { Camera, ViewAnchor } from '../viewport';
import { partMatchesListFilter } from '../filter';
import { groupCheckVisual, groupCountLabel, highlightTargets, progressLabel } from '../group';
import { RPC_TOPIC } from '../protocol';
import {
	cameraFromAnchor,
	captureAnchor,
	classifyPointer,
	fitCamera,
	identityCamera,
	panBy,
	retainSelection,
	svgForExport,
	zoomAroundCenter,
	zoomAt,
} from '../viewport';

const viewport = mustElement('viewport');
const stage = mustElement('stage');
const list = mustElement('list');
const progressEl = mustElement('progress');
const statusEl = mustElement('status');
const editor = mustElement('editor');
const editorTitle = mustElement('editorTitle');
const editorText = mustTextArea('editorText');
const editorDnp = mustInput('editorDnp');
const retryBtn = mustButton('retryBtn');

const optionIds = ['side', 'mode', 'markDnp', 'appendRating', 'showNote', 'showDesignator', 'minFont', 'mirrorBottom', 'rotation', 'hideTp', 'hideH'] as const;
const rpcButtonIds = ['svgBtn', 'pngBtn', 'resetBtn', 'savePart', 'clearPart'] as const;

let view: SheetView | null = null;
let selectedId = '';
let highlightKey: string | null = null;
let ready = false;
let busy = false;
let retryAction: (() => void) | null = null;
let sessionGeneration: number | null = null;
let extraPrefixes: string[] = [];
let boardKey = '';
let camera: Camera = { scale: 1, x: 0, y: 0 };
let anchor: ViewAnchor | null = null;
let drag: {
	pointerId: number;
	x: number;
	y: number;
	lastX: number;
	lastY: number;
	button: number;
	panning: boolean;
} | null = null;
let suppressClick = false;

function mustElement(id: string): HTMLElement {
	const node = document.getElementById(id);
	if (!node)
		throw new Error(`页面缺少 #${id}`);
	return node;
}

function mustButton(id: string): HTMLButtonElement {
	const node = mustElement(id);
	if (!(node instanceof HTMLButtonElement))
		throw new Error(`#${id} 不是按钮`);
	return node;
}

function mustInput(id: string): HTMLInputElement {
	const node = mustElement(id);
	if (!(node instanceof HTMLInputElement))
		throw new Error(`#${id} 不是输入框`);
	return node;
}

function mustTextArea(id: string): HTMLTextAreaElement {
	const node = mustElement(id);
	if (!(node instanceof HTMLTextAreaElement))
		throw new Error(`#${id} 不是文本框`);
	return node;
}

function mustSelect(id: string): HTMLSelectElement {
	const node = mustElement(id);
	if (!(node instanceof HTMLSelectElement))
		throw new Error(`#${id} 不是下拉框`);
	return node;
}

function setStatus(text: string, kind?: 'err' | 'warn'): void {
	statusEl.textContent = text;
	statusEl.className = kind ? `status ${kind}` : 'status';
}

function setControlsEnabled(enabled: boolean): void {
	for (const id of optionIds)
		(mustElement(id) as HTMLInputElement | HTMLSelectElement).disabled = !enabled;
	for (const id of ['search', 'filterMissing', 'filterDnp', 'filterManual'] as const)
		mustInput(id).disabled = !enabled;
	for (const id of rpcButtonIds)
		mustButton(id).disabled = !enabled || busy;
	for (const id of ['fitBtn', 'zoom100Btn', 'zoomInBtn', 'zoomOutBtn', 'clearBtn'] as const)
		mustButton(id).disabled = !view;
	retryBtn.hidden = !retryAction;
	retryBtn.disabled = busy;
}

function optionValue(): RenderOptions {
	const prefixes = extraPrefixes.filter(prefix => prefix !== 'TP' && prefix !== 'H');
	if (mustInput('hideTp').checked)
		prefixes.push('TP');
	if (mustInput('hideH').checked)
		prefixes.push('H');
	const rotation = Number(mustSelect('rotation').value);
	if (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270)
		throw new Error(`旋转角度无效：${mustSelect('rotation').value}`);
	return {
		side: mustSelect('side').value as Side,
		mode: mustSelect('mode').value as RenderOptions['mode'],
		markDnp: mustInput('markDnp').checked,
		appendRating: mustInput('appendRating').checked,
		showNote: mustInput('showNote').checked,
		showDesignator: mustInput('showDesignator').checked,
		minFont: Number(mustInput('minFont').value) || 11,
		mirrorBottom: mustInput('mirrorBottom').checked,
		rotation: rotation as QuarterTurn,
		hiddenPrefixes: prefixes,
	};
}

function fillOptions(options: RenderOptions): void {
	if (document.activeElement?.closest('.toolbar'))
		return;
	mustSelect('side').value = options.side;
	mustSelect('mode').value = options.mode;
	mustInput('markDnp').checked = options.markDnp;
	mustInput('appendRating').checked = options.appendRating;
	mustInput('showNote').checked = options.showNote;
	mustInput('showDesignator').checked = options.showDesignator;
	mustInput('minFont').value = String(options.minFont);
	mustInput('mirrorBottom').checked = options.mirrorBottom;
	mustSelect('rotation').value = String(options.rotation);
	mustInput('hideTp').checked = options.hiddenPrefixes.includes('TP');
	mustInput('hideH').checked = options.hiddenPrefixes.includes('H');
	extraPrefixes = options.hiddenPrefixes.filter(prefix => prefix !== 'TP' && prefix !== 'H');
}

function requireBus(): void {
	if (!eda.sys_MessageBus || typeof eda.sys_MessageBus.rpcCall !== 'function')
		throw new Error('IFrame 未注入 eda.sys_MessageBus.rpcCall。请确认在嘉立创 EDA 扩展窗口内打开，而不是直接用浏览器打开本页。');
}

async function rpc(message: Record<string, unknown>, timeoutMs = 30000): Promise<RpcReply> {
	requireBus();
	const request = message.op === 'handshake'
		? message
		: { ...message, sessionGeneration: requireSession() };
	const raw: unknown = await eda.sys_MessageBus.rpcCall(RPC_TOPIC, request, timeoutMs);
	if (!raw || typeof raw !== 'object')
		throw new Error('宿主返回空响应');
	return raw as RpcReply;
}

function requireSession(): number {
	if (sessionGeneration == null)
		throw new Error('会话尚未握手');
	return sessionGeneration;
}

function applyReply(reply: RpcReply, okStatus?: string, failedRequest?: Record<string, unknown>): boolean {
	if (reply.view)
		applyView(reply);
	if (reply.ok === false) {
		const canRetry = reply.code === 'STORAGE_FAILED' || reply.code === 'NO_BOARD' || reply.code === 'SAVE_FAILED';
		retryAction = canRetry
			? () => {
					if (reply.code === 'STORAGE_FAILED' && reply.failedOp === 'placed')
						return callHost({ op: 'retrySavePlaced' }, '贴片进度已保存');
					if (reply.code === 'STORAGE_FAILED')
						return callHost({ op: 'retrySaveOverrides' }, '手工修改已保存');
					if (reply.code === 'SAVE_FAILED' && failedRequest?.op === 'export')
						return callHost(failedRequest, '已重试保存请求');
					return connect();
				}
			: null;
		if (reply.code === 'NO_BOARD') {
			sessionGeneration = null;
			ready = false;
		}
		setStatus(reply.error || '未知错误', 'err');
		setControlsEnabled(ready);
		return false;
	}
	if (!Number.isSafeInteger(reply.sessionGeneration) || reply.sessionGeneration < 1)
		throw new Error('宿主握手响应缺少有效的会话标识');
	sessionGeneration = reply.sessionGeneration;
	retryAction = null;
	ready = true;
	if (reply.overridesSaved === false)
		setStatus('图纸已更新，但手工修改尚未写入存储', 'warn');
	else if (reply.placedSaved === false)
		setStatus('图纸已更新，但贴片进度尚未写入存储', 'warn');
	else if (reply.exportResult)
		setStatus(`已发起保存请求：${reply.exportResult.filename}（宿主不反馈是否落盘或取消）`, 'warn');
	else if (okStatus)
		setStatus(okStatus);
	else
		setStatus(readyStatus(reply.view));
	setControlsEnabled(true);
	return true;
}

function readyStatus(sheet: SheetView): string {
	const summary = sheet.summary;
	const other = summary.top && summary.bottom ? `顶层 ${summary.top}，底层 ${summary.bottom}` : '';
	return `就绪。本页 ${summary.shown} 个，不贴装 ${summary.dnp}，缺值 ${summary.missing}${other ? `。${other}` : ''}。${progressLabel(sheet.progress)}`;
}

function applyView(packet: { view?: SheetView; options?: RenderOptions; boardKey?: string }): void {
	if (!packet.view)
		return;
	if (!packet.view.groups || !packet.view.progress)
		throw new Error('宿主返回的图纸缺少分组或贴片进度');
	if (packet.boardKey && boardKey && packet.boardKey !== boardKey)
		anchor = null;
	if (packet.boardKey)
		boardKey = packet.boardKey;
	view = packet.view;
	if (packet.options)
		fillOptions(packet.options);
	const kept = retainSelection(
		{ selectedId, highlightKey },
		{
			ids: view.parts.map(part => part.id),
			groupKeys: view.groups.map(group => group.key),
		},
	);
	selectedId = kept.selectedId;
	highlightKey = kept.highlightKey;
	stage.innerHTML = svgForExport(view);
	restoreCamera();
	applyHighlight();
	renderProgress();
	renderList();
	syncEditor();
}

function renderProgress(): void {
	if (!view)
		return;
	progressEl.textContent = progressLabel(view.progress);
	progressEl.className = `progress ${view.progress.state}`;
}

function currentFilter(): { query: string; missingOnly: boolean; dnpOnly: boolean; manualOnly: boolean } {
	return {
		query: mustInput('search').value,
		missingOnly: mustInput('filterMissing').checked,
		dnpOnly: mustInput('filterDnp').checked,
		manualOnly: mustInput('filterManual').checked,
	};
}

function renderList(): void {
	list.replaceChildren();
	if (!view) {
		list.append(emptyRow('没有元件'));
		return;
	}
	const filter = currentFilter();
	const byId = new Map(view.parts.map(part => [part.id, part]));
	let shown = 0;
	for (const group of view.groups) {
		const members = group.ids
			.map(id => byId.get(id))
			.filter((part): part is PartView => !!part && partMatchesListFilter(part, filter));
		if (!members.length)
			continue;
		shown += members.length;
		if (group.batchable && group.ids.length > 1) {
			list.append(groupRow(group));
			for (const part of members)
				list.append(memberRow(part));
		}
		else {
			for (const part of members)
				list.append(memberRow(part, group.batchable ? undefined : '不可批量'));
		}
	}
	if (!shown)
		list.append(emptyRow(view.parts.length ? '没有匹配的元件' : '没有元件'));
}

function groupRow(group: SheetView['groups'][number]): HTMLElement {
	const row = document.createElement('div');
	row.className = group.key === highlightKey ? 'group on' : 'group';
	row.dataset.group = group.key;
	const visual = groupCheckVisual(group.placeable, group.placed);
	row.append(checkBox({
		place: 'group',
		group: group.key,
		checked: visual.checked,
		indeterminate: visual.indeterminate,
		disabled: !group.batchable || group.placeable === 0,
	}));
	const body = document.createElement('div');
	const label = document.createElement('div');
	label.className = 'label';
	label.textContent = group.label;
	const meta = document.createElement('div');
	meta.className = 'meta';
	meta.textContent = groupCountLabel(group);
	body.append(label, meta);
	row.append(body);
	return row;
}

function memberRow(part: PartView, note?: string): HTMLElement {
	const row = document.createElement('div');
	row.className = part.id === selectedId ? 'member on' : 'member';
	row.dataset.part = part.id;
	row.append(checkBox({
		place: 'one',
		part: part.id,
		checked: part.placed,
		indeterminate: false,
		disabled: part.dnp,
	}));
	const body = document.createElement('div');
	const ref = document.createElement('div');
	ref.className = 'ref';
	ref.textContent = part.designator || part.id;
	const val = document.createElement('div');
	val.className = 'val';
	val.textContent = part.text.replace(/\n/g, ' ');
	const meta = document.createElement('div');
	meta.className = 'meta';
	meta.textContent = [note, partFlags(part)].filter(Boolean).join(' · ');
	body.append(ref, val, meta);
	row.append(body);
	return row;
}

function partFlags(part: PartView): string {
	const bits: string[] = [];
	if (part.dnp)
		bits.push('不贴');
	if (part.missing)
		bits.push('缺值');
	if (part.manual)
		bits.push('已改');
	if (part.hidden)
		bits.push('图中已隐藏');
	else if (!part.onSheet)
		bits.push(part.layer === 2 ? '底层，当前图未画' : '顶层，当前图未画');
	else if (part.layer === 2)
		bits.push('底');
	return bits.join(' ');
}

function checkBox(spec: { place: 'group' | 'one'; group?: string; part?: string; checked: boolean; indeterminate: boolean; disabled: boolean }): HTMLInputElement {
	const box = document.createElement('input');
	box.type = 'checkbox';
	box.dataset.place = spec.place;
	if (spec.group)
		box.dataset.group = spec.group;
	if (spec.part)
		box.dataset.part = spec.part;
	box.checked = spec.checked;
	box.indeterminate = spec.indeterminate;
	box.disabled = spec.disabled;
	return box;
}

function emptyRow(text: string): HTMLElement {
	const empty = document.createElement('div');
	empty.className = 'empty';
	empty.textContent = text;
	return empty;
}

function selectPart(id: string, scroll: boolean): void {
	const part = view?.parts.find(item => item.id === id);
	selectedId = part ? id : '';
	highlightKey = part?.groupKey ?? null;
	applyHighlight();
	syncEditor();
	renderList();
	if (!scroll || !selectedId)
		return;
	for (const row of Array.from(list.querySelectorAll('[data-part]'))) {
		if (row.getAttribute('data-part') === selectedId)
			row.scrollIntoView({ block: 'nearest' });
	}
}

function highlightGroup(key: string): void {
	highlightKey = view?.groups.some(group => group.key === key) ? key : null;
	applyHighlight();
	renderList();
}

function clearSelection(): void {
	selectedId = '';
	highlightKey = null;
	editor.hidden = true;
	applyHighlight();
	renderList();
}

function syncEditor(): void {
	const part = view?.parts.find(item => item.id === selectedId);
	if (!part) {
		editor.hidden = true;
		return;
	}
	editor.hidden = false;
	editorTitle.textContent = `${part.designator || part.id} · ${part.groupLabel}`;
	if (document.activeElement !== editorText)
		editorText.value = part.text;
	editorDnp.checked = part.dnp;
}

function applyHighlight(): void {
	const ids = new Set(highlightTargets(view?.parts ?? [], highlightKey));
	stage.classList.toggle('dimming', ids.size > 0);
	for (const node of Array.from(stage.querySelectorAll('[data-id]'))) {
		const id = node.getAttribute('data-id') ?? '';
		const on = ids.has(id);
		node.classList.toggle('hot', on);
		const rect = node.querySelector('rect');
		if (!rect)
			continue;
		rect.setAttribute('stroke', on ? '#d40000' : '#222');
		rect.setAttribute('stroke-width', on ? '2.4' : '1');
	}
}

function viewportSize(): { w: number; h: number } {
	return { w: viewport.clientWidth, h: viewport.clientHeight };
}

function contentSize(): { w: number; h: number } {
	return { w: Math.max(view?.width ?? 1, 1), h: Math.max(view?.height ?? 1, 1) };
}

function usableViewport(): boolean {
	const size = viewportSize();
	return size.w >= 2 && size.h >= 2;
}

function applyTransform(): void {
	stage.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
}

function remember(): void {
	if (!view || !usableViewport())
		return;
	anchor = captureAnchor(camera, viewportSize(), contentSize());
}

function restoreCamera(): void {
	const apply = (): void => {
		if (!view || !usableViewport())
			return;
		camera = anchor
			? cameraFromAnchor(anchor, viewportSize(), contentSize())
			: fitCamera(viewportSize(), contentSize(), 24);
		remember();
		applyTransform();
	};
	apply();
	if (!usableViewport())
		requestAnimationFrame(apply);
}

function zoomBy(factor: number): void {
	if (!view)
		return;
	camera = zoomAroundCenter(camera, viewportSize(), factor);
	remember();
	applyTransform();
}

function fitWindow(): void {
	if (!view)
		return;
	camera = fitCamera(viewportSize(), contentSize(), 24);
	remember();
	applyTransform();
}

function zoom100(): void {
	if (!view)
		return;
	camera = identityCamera(viewportSize(), contentSize());
	remember();
	applyTransform();
}

async function callHost(message: Record<string, unknown>, okStatus?: string): Promise<void> {
	if (busy)
		return;
	busy = true;
	setControlsEnabled(ready);
	setStatus('请求处理中…');
	try {
		const reply = await rpc(message);
		applyReply(reply, okStatus, message);
	}
	catch (error) {
		failConnection(error, '通信失败');
	}
	finally {
		busy = false;
		setControlsEnabled(ready);
	}
}

function failConnection(error: unknown, title: string): void {
	ready = false;
	sessionGeneration = null;
	const message = error instanceof Error ? error.message : String(error);
	retryAction = () => connect();
	stage.style.transform = 'none';
	stage.innerHTML = `<div class="empty">${title}：${escapeHtml(message)}</div>`;
	setStatus(message, 'err');
	setControlsEnabled(false);
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

async function connect(): Promise<void> {
	busy = true;
	retryAction = null;
	setControlsEnabled(false);
	setStatus('正在握手…');
	stage.style.transform = 'none';
	stage.innerHTML = '<div class="empty">正在从扩展主线程读取图纸…</div>';
	try {
		requireBus();
		const reply = await rpc({ op: 'handshake' }, 15000);
		const ok = applyReply(reply);
		if (!ok && !reply.view) {
			stage.style.transform = 'none';
			stage.innerHTML = `<div class="empty">握手失败：${escapeHtml(reply.ok === false ? reply.error : '未知错误')}</div>`;
		}
	}
	catch (error) {
		failConnection(error, '连接失败');
	}
	finally {
		busy = false;
		setControlsEnabled(ready);
	}
}

function sendOptions(): void {
	if (!ready)
		return;
	void callHost({ op: 'setOptions', options: optionValue() });
}

function toggleGroup(key: string): void {
	const group = view?.groups.find(item => item.key === key);
	if (!group || !group.batchable || group.placeable === 0)
		return;
	const ids = group.ids.filter((id) => {
		const part = view?.parts.find(item => item.id === id);
		return part != null && !part.dnp;
	});
	if (!ids.length)
		return;
	void callHost({ op: 'setPlaced', ids, placed: group.placed < group.placeable }, '已更新这一组的贴片进度');
}

function togglePart(id: string): void {
	const part = view?.parts.find(item => item.id === id);
	if (!part || part.dnp)
		return;
	void callHost({ op: 'setPlaced', ids: [id], placed: !part.placed }, part.placed ? '已取消这颗的已贴' : '已标为已贴');
}

async function exportSheet(kind: 'svg' | 'png'): Promise<void> {
	if (!ready || !view || busy)
		return;
	const filename = `${view.filename}.${kind}`;
	const svg = svgForExport(view);
	if (kind === 'svg') {
		await callHost({ op: 'export', kind, filename });
		return;
	}
	busy = true;
	setControlsEnabled(false);
	setStatus('正在生成 PNG…');
	try {
		const b64 = await rasterize(svg, view.width, view.height);
		busy = false;
		await callHost({ op: 'export', kind: 'png', filename, b64 });
	}
	catch (error) {
		busy = false;
		const message = error instanceof Error ? error.message : String(error);
		retryAction = () => {
			void exportSheet('png');
		};
		setStatus(`PNG 失败：${message}`, 'err');
		setControlsEnabled(ready);
	}
}

function rasterize(svg: string, width: number, height: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const image = new Image();
		image.onload = () => {
			const scale = 2;
			const canvas = document.createElement('canvas');
			canvas.width = Math.max(1, Math.round(width * scale));
			canvas.height = Math.max(1, Math.round(height * scale));
			const ctx = canvas.getContext('2d');
			if (!ctx) {
				URL.revokeObjectURL(url);
				reject(new Error('无法创建画布'));
				return;
			}
			ctx.fillStyle = '#fff';
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
			URL.revokeObjectURL(url);
			resolve(canvas.toDataURL('image/png').split(',')[1] ?? '');
		};
		image.onerror = () => {
			URL.revokeObjectURL(url);
			reject(new Error('图片绘制失败'));
		};
		image.src = url;
	});
}

for (const id of optionIds)
	mustElement(id).addEventListener('change', sendOptions);
mustInput('search').addEventListener('input', renderList);
for (const id of ['filterMissing', 'filterDnp', 'filterManual'] as const)
	mustInput(id).addEventListener('change', renderList);
mustButton('savePart').addEventListener('click', () => {
	if (!ready || !selectedId)
		return;
	void callHost({
		op: 'setOverride',
		id: selectedId,
		text: editorText.value,
		dnp: editorDnp.checked,
	}, '已写回这颗元件');
});
mustButton('clearPart').addEventListener('click', () => {
	if (!ready || !selectedId)
		return;
	void callHost({ op: 'clearOverride', id: selectedId }, '已恢复自动文字');
});
mustButton('resetBtn').addEventListener('click', () => {
	if (!ready)
		return;
	void callHost({ op: 'resetOverrides' }, '已清除全部手工修改');
});
mustButton('svgBtn').addEventListener('click', () => {
	void exportSheet('svg');
});
mustButton('pngBtn').addEventListener('click', () => {
	void exportSheet('png');
});
mustButton('fitBtn').addEventListener('click', fitWindow);
mustButton('zoom100Btn').addEventListener('click', zoom100);
mustButton('zoomInBtn').addEventListener('click', () => zoomBy(1.25));
mustButton('zoomOutBtn').addEventListener('click', () => zoomBy(1 / 1.25));
mustButton('clearBtn').addEventListener('click', clearSelection);
retryBtn.addEventListener('click', () => {
	if (!retryAction || busy)
		return;
	const action = retryAction;
	retryAction = null;
	action();
});

list.addEventListener('click', (event) => {
	const target = event.target;
	if (!(target instanceof Element) || target.closest('input'))
		return;
	const partRow = target.closest('[data-part]');
	const groupRowNode = target.closest('[data-group]');
	if (partRow)
		selectPart(partRow.getAttribute('data-part') ?? '', false);
	else if (groupRowNode)
		highlightGroup(groupRowNode.getAttribute('data-group') ?? '');
});
list.addEventListener('change', (event) => {
	const target = event.target;
	if (!(target instanceof HTMLInputElement))
		return;
	if (target.dataset.place === 'group' && target.dataset.group)
		toggleGroup(target.dataset.group);
	else if (target.dataset.place === 'one' && target.dataset.part)
		togglePart(target.dataset.part);
});

viewport.addEventListener('pointerdown', (event) => {
	if (event.button !== 0 && event.button !== 1)
		return;
	if (event.button === 1)
		event.preventDefault();
	viewport.setPointerCapture(event.pointerId);
	drag = {
		pointerId: event.pointerId,
		x: event.clientX,
		y: event.clientY,
		lastX: event.clientX,
		lastY: event.clientY,
		button: event.button,
		panning: false,
	};
});
viewport.addEventListener('pointermove', (event) => {
	if (!drag || event.pointerId !== drag.pointerId)
		return;
	const distance = Math.hypot(event.clientX - drag.x, event.clientY - drag.y);
	if (!drag.panning) {
		if (classifyPointer({ button: drag.button, distance, targetIsPart: false }) !== 'pan')
			return;
		drag.panning = true;
		viewport.classList.add('panning');
	}
	camera = panBy(camera, event.clientX - drag.lastX, event.clientY - drag.lastY);
	drag.lastX = event.clientX;
	drag.lastY = event.clientY;
	applyTransform();
});
viewport.addEventListener('pointerup', (event) => {
	if (!drag || event.pointerId !== drag.pointerId)
		return;
	const distance = Math.hypot(event.clientX - drag.x, event.clientY - drag.y);
	const hit = document.elementFromPoint(event.clientX, event.clientY);
	const node = hit instanceof Element ? hit.closest('[data-id]') : null;
	const action = classifyPointer({
		button: drag.button,
		distance,
		targetIsPart: node != null,
	});
	const panned = drag.panning;
	drag = null;
	viewport.classList.remove('panning');
	if (panned || action === 'pan') {
		suppressClick = true;
		remember();
		return;
	}
	if (action === 'select' && node)
		selectPart(node.getAttribute('data-id') ?? '', true);
	else if (action === 'clear')
		clearSelection();
});
viewport.addEventListener('pointercancel', () => {
	drag = null;
	viewport.classList.remove('panning');
});
viewport.addEventListener('click', (event) => {
	if (!suppressClick)
		return;
	suppressClick = false;
	event.preventDefault();
	event.stopPropagation();
}, true);
viewport.addEventListener('auxclick', (event) => {
	if (event.button === 1)
		event.preventDefault();
});
viewport.addEventListener('wheel', (event) => {
	if (!view || event.deltaY === 0)
		return;
	event.preventDefault();
	const rect = viewport.getBoundingClientRect();
	const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
	camera = zoomAt(camera, event.clientX - rect.left, event.clientY - rect.top, factor);
	remember();
	applyTransform();
}, { passive: false });
window.addEventListener('resize', () => {
	if (!anchor || !view || !usableViewport())
		return;
	camera = cameraFromAnchor(anchor, viewportSize(), contentSize());
	applyTransform();
});

document.documentElement.dataset.valueMapStarted = 'true';
setControlsEnabled(false);
void connect();
