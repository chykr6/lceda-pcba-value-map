/** A4 竖向。边距与预览页 @page 一致，绘图区再为标题栏留出高度。 */
export const A4_PAGE_MM = { width: 210, height: 297 };

export const A4_MARGIN_MM = 10;

export const A4_SHEET_MM = {
	width: A4_PAGE_MM.width - A4_MARGIN_MM * 2,
	height: A4_PAGE_MM.height - A4_MARGIN_MM * 2,
};

export const PRINT_TITLE_BAND_MM = 28;

export interface PrintPageSource {
	side: 'top' | 'bottom';
	sideLabel: string;
	svg: string;
	width: number;
	height: number;
}

export interface PrintTitle {
	boardName: string;
	version: string;
	date: string;
}

export interface FittedBox {
	scale: number;
	drawW: number;
	drawH: number;
}

export function drawingFrameMm(showTitle: boolean): { w: number; h: number } {
	return {
		w: A4_SHEET_MM.width,
		h: A4_SHEET_MM.height - (showTitle ? PRINT_TITLE_BAND_MM : 0),
	};
}

/** 整图等比放进纸面。任一轴超出都算失败，不能裁切。 */
export function fitContain(contentW: number, contentH: number, frameW: number, frameH: number): FittedBox {
	if (!(contentW > 0) || !(contentH > 0) || !(frameW > 0) || !(frameH > 0))
		throw new Error('打印缩放的尺寸必须为正数');
	const scale = Math.min(frameW / contentW, frameH / contentH);
	const drawW = contentW * scale;
	const drawH = contentH * scale;
	if (drawW - frameW > 1e-6 || drawH - frameH > 1e-6)
		throw new Error('图纸超出 A4 纸面');
	return { scale, drawW, drawH };
}

/**
 * 打印页使用每面图纸原文。标题栏在 SVG 外面，避免长板缩放时把标题裁掉。
 * 宿主 API 没有 PDF 接口；这份 HTML 交给 window.print，PDF 由系统对话框「另存为 PDF」生成。
 */
export function composeA4Document(pages: readonly PrintPageSource[], title: PrintTitle | null): string {
	if (!pages.length)
		throw new Error('没有可打印的页面');
	return pages.map((page) => {
		assertDrawingFits(page, title != null);
		const header = title
			? `<header class="sheet-title"><div>板名 ${esc(title.boardName)}</div><div>版本 ${esc(title.version)}</div><div>面别 ${esc(page.sideLabel)}</div><div>日期 ${esc(title.date)}</div></header>`
			: '';
		return `<section class="sheet-page" data-side="${page.side}">${header}<div class="sheet-drawing">${page.svg}</div></section>`;
	}).join('');
}

function assertDrawingFits(page: PrintPageSource, showTitle: boolean): void {
	const frame = drawingFrameMm(showTitle);
	fitContain(page.width, page.height, frame.w, frame.h);
	if (!page.svg.includes('preserveAspectRatio="xMidYMid meet"'))
		throw new Error(`打印页 ${page.sideLabel} 缺少等比适配`);
	if (!page.svg.includes(`viewBox="0 0 ${trimNum(page.width)} ${trimNum(page.height)}"`))
		throw new Error(`打印页 ${page.sideLabel} 的 viewBox 与整图尺寸不一致`);
}

function trimNum(value: number): string {
	return (Math.round(value * 100) / 100).toString();
}

function esc(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}
