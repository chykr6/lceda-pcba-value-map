import type { PartView, PngScale, QuarterTurn, RenderOptions, SheetView, Side } from '../model';
import type { RpcReply } from '../protocol';
import type { Camera, ViewAnchor } from '../viewport';
import { batchChanges, batchRejection, describeBatch } from '../batch';
import { partMatchesListFilter } from '../filter';
import { groupCheckVisual, groupCountLabel, highlightTargets, progressLabel } from '../group';
import { NUDGE_MIL, nudgeOffset } from '../label-adjust';
import { pngPixelSize } from '../png';
import { composeA4Document } from '../print';
import { RPC_TOPIC } from '../protocol';
import { defaultOptions } from '../render';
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
const editor = mustDetails('editor');
const batch = mustDetails('batch');
const settings = mustDetails('settings');
const resetConfirm = mustDetails('resetConfirm');
const partsPanel = mustElement('partsPanel');
const editorTitle = mustElement('editorTitle');
const editorText = mustTextArea('editorText');
const editorDnp = mustInput('editorDnp');
const retryBtn = mustButton('retryBtn');
const printRoot = mustElement('printRoot');

const optionIds = ['side', 'mode', 'color', 'markDnp', 'appendRating', 'showNote', 'showDesignator', 'minFont', 'mirrorBottom', 'rotation', 'hideTp', 'hideH', 'pngScale', 'showTitle', 'titleVersion', 'titleDate'] as const;
const rpcButtonIds = ['simpleBtn', 'svgBtn', 'pngBtn', 'printBtn', 'reloadBtn', 'resetBtn', 'savePart', 'clearPart', 'clearLayout', 'batchValueApply', 'batchValueClear', 'batchFootprintApply', 'batchFootprintClear'] as const;
const editorFieldIds = ['editorText', 'editorDnp', 'labelRotation', 'offsetX', 'offsetY', 'labelFont', 'batchChangeText', 'batchChangeDnp', 'batchHidden'] as const;

let view: SheetView | null = null;
let options: RenderOptions | null = null;
let boardName = '';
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

function mustDetails(id: string): HTMLDetailsElement {
	const node = mustElement(id);
	if (!(node instanceof HTMLDetailsElement))
		throw new Error(`#${id} 不是折叠面板`);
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
		(mustElement(id) as HTMLInputElement | HTMLSelectElement).disabled = !enabled || busy;
	if (options?.mode !== 'production') {
		mustInput('appendRating').disabled = true;
		mustInput('showNote').disabled = true;
	}
	list.inert = !enabled || busy;
	for (const id of ['search', 'filterMissing', 'filterDnp', 'filterManual'] as const)
		mustInput(id).disabled = !enabled;
	for (const id of rpcButtonIds)
		mustButton(id).disabled = !enabled || busy;
	for (const id of ['fitBtn', 'zoom100Btn', 'zoomInBtn', 'zoomOutBtn', 'clearBtn'] as const)
		mustButton(id).disabled = !view;
	for (const id of editorFieldIds)
		(mustElement(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).disabled = !enabled || busy;
	for (const id of ['nudgeLeft', 'nudgeRight', 'nudgeUp', 'nudgeDown'] as const)
		mustButton(id).disabled = !enabled || busy;
	for (const node of Array.from(document.querySelectorAll('input[name="batchScope"]'))) {
		if (node instanceof HTMLInputElement)
			node.disabled = !enabled || busy;
	}
	retryBtn.hidden = !retryAction;
	retryBtn.disabled = busy;
	syncBatch();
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
	const pngScale = Number(mustSelect('pngScale').value);
	if (pngScale !== 2 && pngScale !== 3)
		throw new Error(`PNG 倍数无效：${mustSelect('pngScale').value}`);
	return {
		side: mustSelect('side').value as Side,
		mode: mustSelect('mode').value as RenderOptions['mode'],
		color: mustInput('color').checked,
		markDnp: mustInput('markDnp').checked,
		appendRating: mustInput('appendRating').checked,
		showNote: mustInput('showNote').checked,
		showDesignator: mustInput('showDesignator').checked,
		minFont: mustInput('minFont').valueAsNumber,
		mirrorBottom: mustInput('mirrorBottom').checked,
		rotation: rotation as QuarterTurn,
		hiddenPrefixes: prefixes,
		pngScale,
		showTitle: mustInput('showTitle').checked,
		titleVersion: mustInput('titleVersion').value,
		titleDate: mustInput('titleDate').value.trim(),
	};
}

function fillOptions(options: RenderOptions): void {
	mustSelect('side').value = options.side;
	mustSelect('mode').value = options.mode;
	mustInput('color').checked = options.color;
	mustInput('markDnp').checked = options.markDnp;
	mustInput('appendRating').checked = options.appendRating;
	mustInput('showNote').checked = options.showNote;
	mustInput('showDesignator').checked = options.showDesignator;
	mustInput('minFont').value = String(options.minFont);
	mustInput('mirrorBottom').checked = options.mirrorBottom;
	mustSelect('rotation').value = String(options.rotation);
	mustInput('hideTp').checked = options.hiddenPrefixes.includes('TP');
	mustInput('hideH').checked = options.hiddenPrefixes.includes('H');
	mustSelect('pngScale').value = String(options.pngScale);
	mustInput('showTitle').checked = options.showTitle;
	mustInput('titleVersion').value = options.titleVersion;
	mustInput('titleDate').value = options.titleDate;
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
	if (reply.boardName)
		boardName = reply.boardName;
	if (reply.view)
		applyView(reply);
	if (reply.ok === false) {
		const canRetry = reply.code === 'STORAGE_FAILED' || reply.code === 'NO_BOARD' || reply.code === 'SAVE_FAILED' || reply.failedOp === 'reload';
		retryAction = canRetry
			? () => {
					if (reply.failedOp === 'placed')
						return callHost({ op: 'retrySavePlaced' }, '贴片进度已保存');
					if (reply.failedOp === 'preferences')
						return callHost({ op: 'retrySavePreferences' }, '视图选项已保存');
					if (reply.failedOp === 'reload')
						return callHost({ op: 'reloadBoard' }, '已重新读取当前 PCB');
					if (reply.failedOp === 'export' && failedRequest?.op === 'export')
						return callHost(failedRequest, '已重试保存请求');
					if (reply.code === 'STORAGE_FAILED')
						return callHost({ op: 'retrySaveOverrides' }, '手工修改已保存');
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
	else if (reply.preferencesSaved === false)
		setStatus('图纸已更新，但视图选项尚未写入存储', 'warn');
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
	return `就绪 · 图中 ${summary.shown} 颗 · 不贴装 ${summary.dnp} · 缺值 ${summary.missing}${other ? ` · ${other}` : ''}`;
}

function applyView(packet: { view?: SheetView; options?: RenderOptions; boardKey?: string }): void {
	if (!packet.view)
		return;
	if (!packet.view.groups || !packet.view.progress)
		throw new Error('宿主返回的图纸缺少分组或贴片进度');
	if (packet.boardKey && boardKey && packet.boardKey !== boardKey) {
		anchor = null;
		selectedId = '';
		highlightKey = null;
	}
	if (packet.boardKey)
		boardKey = packet.boardKey;
	view = packet.view;
	if (packet.options) {
		options = packet.options;
		fillOptions(packet.options);
	}
	const kept = retainSelection(
		{ selectedId, highlightKey },
		{
			ids: view.parts.map(part => part.id),
			groupKeys: view.groups.map(group => group.key),
		},
	);
	selectedId = kept.selectedId;
	highlightKey = view.parts.find(part => part.id === selectedId)?.groupKey ?? kept.highlightKey;
	stage.innerHTML = svgForExport(view);
	// 导出 SVG 按物理毫米标注纸张大小，预览相机使用 viewBox 坐标。
	stage.style.width = `${view.width}px`;
	stage.style.height = `${view.height}px`;
	restoreCamera();
	applyHighlight();
	renderProgress();
	renderList();
	syncEditor();
	syncBatch();
}

function renderProgress(): void {
	if (!view)
		return;
	progressEl.textContent = progressLabel(view.progress);
	progressEl.className = `progress ${view.progress.state}`;
	const meter = mustElement('progressMeter');
	meter.hidden = view.progress.placeable === 0;
	if (view.progress.placeable) {
		meter.setAttribute('max', String(view.progress.placeable));
		meter.setAttribute('value', String(view.progress.placed));
	}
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
		const grouped = group.batchable && group.ids.length > 1;
		if (grouped)
			list.append(groupRow(group));
		for (const part of members)
			list.append(memberRow(part, grouped));
	}
	mustElement('resultCount').textContent = `${shown} 颗`;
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

function memberRow(part: PartView, grouped: boolean): HTMLElement {
	const row = document.createElement('div');
	row.className = part.id === selectedId ? 'member on' : 'member';
	row.classList.toggle('grouped', grouped);
	row.dataset.part = part.id;
	row.dataset.kind = part.dnp ? 'dnp' : part.kind;
	row.title = `${part.designator} · ${part.text} · ${part.footprintLabel}${part.batchable ? '' : ' · 不可按值批量修改'}`;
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
	meta.textContent = partFlags(part);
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
		bits.push('隐藏');
	else if (!part.onSheet)
		bits.push(part.layer === 2 ? '底层未显示' : '顶层未显示');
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

function selectPart(id: string): void {
	const part = view?.parts.find(item => item.id === id);
	selectedId = part ? id : '';
	highlightKey = part?.groupKey ?? null;
	batch.open = false;
	editor.open = true;
	applyHighlight();
	syncEditor();
	renderList();
	syncBatch();
	list.querySelector('.member.on')?.scrollIntoView({ block: 'nearest' });
}

function highlightGroup(key: string): void {
	selectedId = '';
	syncEditor();
	highlightKey = view?.groups.some(group => group.key === key) ? key : null;
	applyHighlight();
	renderList();
	syncBatch();
}

function clearSelection(): void {
	selectedId = '';
	highlightKey = null;
	editor.hidden = true;
	applyHighlight();
	renderList();
	syncBatch();
}

function syncEditor(): void {
	const part = view?.parts.find(item => item.id === selectedId);
	if (!part) {
		editor.hidden = true;
		return;
	}
	editor.hidden = false;
	editorTitle.textContent = `${part.designator || part.id} · ${part.groupLabel}`;
	editorText.value = part.text;
	editorDnp.checked = part.dnp;
	mustElement('crossHint').hidden = !(part.dnp && options?.markDnp);
	mustSelect('labelRotation').value = String(part.labelRotation ?? 'auto');
	mustInput('offsetX').value = String(part.offsetX);
	mustInput('offsetY').value = String(part.offsetY);
	mustInput('labelFont').value = part.fontSize == null ? '' : String(part.fontSize);
	mustButton('locateBtn').disabled = !part.onSheet;
	mustButton('locateBtn').textContent = part.onSheet ? '放大定位' : offSheetLabel(part);
}

function offSheetLabel(part: PartView): string {
	return part.hidden ? '已隐藏' : part.layer === 2 ? '请切到底层' : '请切到顶层';
}

function locateSelected(): void {
	const part = view?.parts.find(item => item.id === selectedId);
	if (!part)
		return;
	if (!part.onSheet) {
		setStatus(`${part.designator} · ${offSheetLabel(part)}`, 'warn');
		return;
	}
	const rect = stage.querySelector('.selected > rect');
	if (!rect)
		throw new Error(`图纸缺少 ${part.designator} 的元件框`);
	const target = rect.getBoundingClientRect();
	const frame = viewport.getBoundingClientRect();
	camera = panBy(
		camera,
		frame.left + frame.width / 2 - target.left - target.width / 2,
		frame.top + frame.height / 2 - target.top - target.height / 2,
	);
	// 用视口的三分之一显示目标，缩放上限沿用整个预览的约束。
	zoomBy(Math.min(frame.width / target.width, frame.height / target.height) / 3);
}

function applyHighlight(): void {
	const ids = new Set(highlightTargets(view?.parts ?? [], highlightKey));
	stage.classList.toggle('dimming', ids.size > 0);
	for (const node of Array.from(stage.querySelectorAll('[data-id]'))) {
		const id = node.getAttribute('data-id') ?? '';
		node.classList.toggle('hot', ids.has(id));
		node.classList.toggle('selected', id === selectedId);
	}
	mustButton('clearBtn').hidden = !selectedId && !highlightKey;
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
	mustElement('zoomLevel').textContent = `${Math.round(camera.scale * 100)}%`;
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
		const drawing = stage.querySelector<SVGGElement>('g[data-drawing]')!;
		const bounds = drawing.getBBox();
		if (anchor) {
			camera = cameraFromAnchor(anchor, viewportSize(), contentSize());
		}
		else if (bounds.width && bounds.height) {
			// 屏幕优先看清板图。纸张上下的留白只影响整页导出和打印。
			const fit = fitCamera(viewportSize(), { w: bounds.width, h: bounds.height }, 24);
			camera = panBy(fit, -bounds.x * fit.scale, -bounds.y * fit.scale);
		}
		else {
			camera = fitCamera(viewportSize(), contentSize(), 24);
		}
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
	anchor = null;
	restoreCamera();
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
	view = null;
	printRoot.replaceChildren();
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
	if (!ready || !options)
		return;
	if (!mustInput('minFont').reportValidity()) {
		mustInput('minFont').value = String(options.minFont);
		return;
	}
	void callHost({ op: 'setOptions', options: optionValue() });
}

function simplifyLabels(): void {
	if (!options)
		return;
	const { mode, color, markDnp, appendRating, showNote, showDesignator, showTitle, minFont, hiddenPrefixes } = defaultOptions();
	void callHost({
		op: 'setOptions',
		options: {
			mode,
			color,
			markDnp,
			appendRating,
			showNote,
			showDesignator,
			showTitle,
			minFont,
			hiddenPrefixes: [...new Set([...options.hiddenPrefixes, ...hiddenPrefixes])],
		},
	}, '已恢复黑白简洁标注，保留手工修改');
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
	const scale = readPngScale();
	busy = true;
	setControlsEnabled(false);
	setStatus(`正在生成 ${scale}× PNG…`);
	try {
		const raster = await rasterize(svg, view.width, view.height, scale);
		busy = false;
		await callHost({ op: 'export', kind: 'png', filename, b64: raster.b64, pngScale: scale });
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

function readPngScale(): PngScale {
	const scale = Number(mustSelect('pngScale').value);
	if (scale !== 2 && scale !== 3)
		throw new Error(`PNG 倍数无效：${mustSelect('pngScale').value}`);
	return scale;
}

function rasterize(svg: string, width: number, height: number, scale: PngScale): Promise<{ b64: string; width: number; height: number }> {
	return new Promise((resolve, reject) => {
		const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const image = new Image();
		image.onload = () => {
			const pixels = pngPixelSize(width, height, scale);
			const canvas = document.createElement('canvas');
			canvas.width = pixels.width;
			canvas.height = pixels.height;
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
			if (canvas.width !== pixels.width || canvas.height !== pixels.height)
				reject(new Error(`PNG 像素 ${canvas.width}×${canvas.height} 与 ${scale}× 要求的 ${pixels.width}×${pixels.height} 不一致`));
			else
				resolve({ b64: canvas.toDataURL('image/png').split(',')[1] ?? '', width: canvas.width, height: canvas.height });
		};
		image.onerror = () => {
			URL.revokeObjectURL(url);
			reject(new Error('图片绘制失败'));
		};
		image.src = url;
	});
}

function currentBatchScope(): 'current-side' | 'board' {
	const selected = document.querySelector('input[name="batchScope"]:checked');
	return selected instanceof HTMLInputElement && selected.value === 'board' ? 'board' : 'current-side';
}

function syncBatch(): void {
	const valueSummary = mustElement('batchValueSummary');
	const footprintSummary = mustElement('batchFootprintSummary');
	const changeText = mustInput('batchChangeText').checked;
	const changeDnp = mustInput('batchChangeDnp').checked;
	const hasChanges = changeText || changeDnp;
	mustTextArea('batchText').disabled = !ready || busy || !changeText;
	mustInput('batchDnp').disabled = !ready || busy || !changeDnp;
	if (!view || !options || !highlightKey) {
		batch.hidden = true;
		batch.open = false;
		return;
	}
	batch.hidden = false;
	const side = options.side;
	const includeHidden = mustInput('batchHidden').checked;
	const scope = currentBatchScope();
	const part = view.parts.find(item => item.id === selectedId);
	const valueGroup = view.groups.find(group => group.key === highlightKey);
	if (!valueGroup)
		throw new Error(`图纸缺少分组 ${highlightKey}`);
	mustElement('batchTitle').textContent = part ? '批量编辑 · 同值或同封装' : `批量编辑 · ${valueGroup.label}`;
	mustElement('batchFootprint').hidden = !part;
	const { parts } = view;
	function describe(by: 'value' | 'footprint', key: string, summary: HTMLElement, prefix: string): void {
		const query = { by, key, scope, includeHidden, side };
		const described = describeBatch(parts, query);
		const rejection = batchRejection(parts, query, described);
		summary.textContent = prefix + (rejection ? `${described.summary}。${rejection}` : described.summary);
		const enabled = !rejection && !busy && ready;
		const target = by === 'value' ? 'batchValue' : 'batchFootprint';
		const apply = mustButton(`${target}Apply`);
		apply.disabled = !enabled || !hasChanges;
		apply.textContent = `应用到${by === 'value' ? '同值' : '同封装'} ${described.ids.length} 颗`;
		mustButton(`${target}Clear`).disabled = !enabled;
	}
	describe('value', valueGroup.key, valueSummary, '');
	if (part)
		describe('footprint', part.footprintKey, footprintSummary, `${part.footprintLabel}。`);
}

function readLabelFont(): number | null {
	const raw = mustInput('labelFont').value.trim();
	if (!raw)
		return null;
	const value = Number(raw);
	if (!Number.isFinite(value))
		throw new Error('独立字号不是数字');
	return value;
}

function readOffset(id: 'offsetX' | 'offsetY'): number {
	const value = Number(mustInput(id).value);
	if (!Number.isFinite(value))
		throw new Error(id === 'offsetX' ? 'X 偏移不是数字' : 'Y 偏移不是数字');
	return value;
}

function partOverridePayload(patch: { offsetX?: number; offsetY?: number } = {}): Record<string, unknown> {
	const part = view?.parts.find(item => item.id === selectedId);
	if (!part)
		throw new Error('还没有选中元件');
	const direction = mustSelect('labelRotation').value;
	if (direction !== 'auto' && direction !== '0' && direction !== '90')
		throw new Error('标签方向只支持自动、水平或竖排');
	return {
		op: 'setOverride',
		id: selectedId,
		...(editorText.value !== part.text && { text: editorText.value }),
		...(editorDnp.checked !== part.dnp && { dnp: editorDnp.checked }),
		labelRotation: direction === 'auto' ? null : Number(direction),
		offsetX: patch.offsetX ?? readOffset('offsetX'),
		offsetY: patch.offsetY ?? readOffset('offsetY'),
		fontSize: readLabelFont(),
	};
}

function nudge(direction: 'left' | 'right' | 'up' | 'down'): void {
	if (!ready || !selectedId || !view || !options)
		return;
	const part = view.parts.find(item => item.id === selectedId);
	if (!part)
		return;
	const pose = {
		mirrorX: part.layer === 2 && options.mirrorBottom,
		rotation: options.rotation,
	};
	let base: { x: number; y: number };
	try {
		base = { x: readOffset('offsetX'), y: readOffset('offsetY') };
	}
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		setStatus(message, 'err');
		return;
	}
	const moved = nudgeOffset(base, direction, pose, NUDGE_MIL);
	mustInput('offsetX').value = String(moved.x);
	mustInput('offsetY').value = String(moved.y);
	try {
		void callHost(partOverridePayload({ offsetX: moved.x, offsetY: moved.y }), `已按视图方向移动 ${NUDGE_MIL} mil`);
	}
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		setStatus(message, 'err');
	}
}

function preparePrint(): void {
	if (view && options) {
		printRoot.innerHTML = composeA4Document(view.pages, options.showTitle
			? { boardName, version: options.titleVersion, date: view.resolvedTitleDate }
			: null);
	}
}

function printA4(): void {
	if (!ready || !view || !options || busy)
		return;
	const printFn = window.print;
	if (typeof printFn !== 'function') {
		setStatus('当前环境没有系统打印（window.print）。已停止，没有改存 SVG 或 PNG。', 'err');
		return;
	}
	if (!view.pages.length) {
		setStatus('没有可打印的页面。', 'err');
		return;
	}
	if (options.showTitle && !/^\d{4}-\d{2}-\d{2}$/.test(view.resolvedTitleDate)) {
		setStatus('标题栏缺少日期。已停止，没有改存其他格式。', 'err');
		return;
	}
	try {
		preparePrint();
	}
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		setStatus(`无法排版 A4：${message}。已停止，没有改存其他格式。`, 'err');
		return;
	}
	try {
		printFn.call(window);
		setStatus('已打开系统打印。若要 PDF，请在对话框中选择「另存为 PDF」。扩展无法确认是否已保存。', 'warn');
	}
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		setStatus(`系统打印失败：${message}。已停止，没有改存其他格式。`, 'err');
	}
}

function batchPayload(by: 'value' | 'footprint', op: 'batchOverride' | 'clearBatch'): Record<string, unknown> | null {
	if (!view || !options)
		return null;
	const part = view.parts.find(item => item.id === selectedId);
	const key = by === 'value' ? (highlightKey || part?.groupKey || '') : (part?.footprintKey ?? '');
	if (!key) {
		setStatus(by === 'value' ? '还没有同值目标' : '还没有同封装目标', 'err');
		return null;
	}
	const request: Record<string, unknown> = {
		op,
		by,
		key,
		scope: currentBatchScope(),
		includeHidden: mustInput('batchHidden').checked,
	};
	if (op === 'batchOverride') {
		const changes = batchChanges({
			changeText: mustInput('batchChangeText').checked,
			text: mustTextArea('batchText').value,
			changeDnp: mustInput('batchChangeDnp').checked,
			dnp: mustInput('batchDnp').checked,
		});
		if (!Object.keys(changes).length) {
			setStatus('请先选择要批量修改的字段。', 'err');
			return null;
		}
		Object.assign(request, changes);
	}
	return request;
}

for (const id of optionIds)
	mustElement(id).addEventListener('change', sendOptions);
mustButton('simpleBtn').addEventListener('click', simplifyLabels);
mustButton('sideToggle').addEventListener('click', () => {
	partsPanel.hidden = !partsPanel.hidden;
	mustButton('sideToggle').setAttribute('aria-expanded', String(!partsPanel.hidden));
});
document.addEventListener('click', (event) => {
	if (event.target instanceof Node && !settings.contains(event.target))
		settings.open = false;
});
document.addEventListener('keydown', (event) => {
	if (event.key === 'Escape')
		settings.open = false;
});
settings.addEventListener('toggle', () => {
	if (!settings.open)
		resetConfirm.open = false;
});
editor.addEventListener('toggle', () => {
	if (editor.open)
		batch.open = false;
});
batch.addEventListener('toggle', () => {
	if (batch.open)
		editor.open = false;
});
mustButton('locateBtn').addEventListener('click', locateSelected);
mustInput('search').addEventListener('input', renderList);
mustInput('search').addEventListener('keydown', (event) => {
	if (!view || event.key !== 'Enter' || event.isComposing)
		return;
	const filter = currentFilter();
	const query = filter.query.trim().toUpperCase();
	if (!query)
		return;
	const matches = view.parts.filter(part => partMatchesListFilter(part, filter));
	const target = matches.find(part => part.designator.toUpperCase() === query) ?? matches[0];
	if (target) {
		selectPart(target.id);
		locateSelected();
	}
});
for (const id of ['filterMissing', 'filterDnp', 'filterManual'] as const)
	mustInput(id).addEventListener('change', renderList);
mustButton('savePart').addEventListener('click', () => {
	if (!ready || !selectedId)
		return;
	try {
		void callHost(partOverridePayload(), '已应用这颗的修改');
	}
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		setStatus(message, 'err');
	}
});
mustButton('clearLayout').addEventListener('click', () => {
	if (!ready || !selectedId)
		return;
	void callHost({ op: 'clearLayout', id: selectedId }, '已恢复这颗的自动布局');
});
mustButton('clearPart').addEventListener('click', () => {
	if (!ready || !selectedId)
		return;
	void callHost({ op: 'clearOverride', id: selectedId }, '已恢复这颗的全部修改');
});
mustButton('resetBtn').addEventListener('click', () => {
	if (!ready)
		return;
	settings.open = false;
	void callHost({ op: 'resetOverrides' }, '已清除全板修改');
});
mustButton('reloadBtn').addEventListener('click', () => {
	if (!ready)
		return;
	void callHost({ op: 'reloadBoard' }, '已重新读取当前 PCB');
});
mustButton('printBtn').addEventListener('click', printA4);
window.addEventListener('beforeprint', preparePrint);
for (const [id, direction] of [['nudgeLeft', 'left'], ['nudgeRight', 'right'], ['nudgeUp', 'up'], ['nudgeDown', 'down']] as const)
	mustButton(id).addEventListener('click', () => nudge(direction));
mustInput('batchHidden').addEventListener('change', syncBatch);
mustInput('batchChangeText').addEventListener('change', syncBatch);
mustInput('batchChangeDnp').addEventListener('change', syncBatch);
for (const node of Array.from(document.querySelectorAll('input[name="batchScope"]')))
	node.addEventListener('change', syncBatch);
mustButton('batchValueApply').addEventListener('click', () => {
	const request = batchPayload('value', 'batchOverride');
	if (request)
		void callHost(request, '已按同值写回');
});
mustButton('batchValueClear').addEventListener('click', () => {
	const request = batchPayload('value', 'clearBatch');
	if (request)
		void callHost(request, '已恢复这批同值的文字和不贴装');
});
mustButton('batchFootprintApply').addEventListener('click', () => {
	const request = batchPayload('footprint', 'batchOverride');
	if (request)
		void callHost(request, '已按同封装写回');
});
mustButton('batchFootprintClear').addEventListener('click', () => {
	const request = batchPayload('footprint', 'clearBatch');
	if (request)
		void callHost(request, '已恢复这批同封装的文字和不贴装');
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
		selectPart(partRow.getAttribute('data-part') ?? '');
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
		selectPart(node.getAttribute('data-id') ?? '');
	else if (action === 'clear')
		clearSelection();
});
viewport.addEventListener('pointercancel', () => {
	drag = null;
	viewport.classList.remove('panning');
});
viewport.addEventListener('dblclick', (event) => {
	if (event.target instanceof Element && !event.target.closest('[data-id]'))
		fitWindow();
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
new ResizeObserver(restoreCamera).observe(viewport);

document.documentElement.dataset.valueMapStarted = 'true';
setControlsEnabled(false);
void connect();
