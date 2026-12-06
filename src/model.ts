export interface BBox {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export interface Pt {
	x: number;
	y: number;
}

/** 一块已经落到板坐标系（单位 mil，Y 向上）的元件。 */
export interface ComponentModel {
	id: string;
	designator: string;
	name: string;
	mpn: string;
	supplierId: string;
	footprint: string;
	/** 1 顶层，2 底层 */
	layer: number;
	x: number;
	y: number;
	/** 原理图里标成不加入 BOM，或属性里写了不贴。 */
	dnp: boolean;
	other: Record<string, string>;
	bbox: BBox;
}

export interface BoardModel {
	name: string;
	key: string;
	paths: Pt[][];
	components: ComponentModel[];
}

export type Side = 'top' | 'bottom' | 'both';

export type LabelMode = 'production' | 'value' | 'name' | 'mpn' | 'supplier' | 'footprint';

export interface RenderOptions {
	side: Side;
	mode: LabelMode;
	markDnp: boolean;
	showDesignator: boolean;
	appendRating: boolean;
	showNote: boolean;
	minFont: number;
}

export interface PartOverride {
	text?: string;
	dnp?: boolean;
}

export interface PartView {
	id: string;
	designator: string;
	text: string;
	dnp: boolean;
	layer: number;
	missing: boolean;
}

export interface ViewSummary {
	shown: number;
	dnp: number;
	missing: number;
	top: number;
	bottom: number;
}

export interface SheetView {
	svg: string;
	width: number;
	height: number;
	parts: PartView[];
	summary: ViewSummary;
	filename: string;
}
