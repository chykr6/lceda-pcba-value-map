import type { PlacementProgress, ValueGroup } from './group';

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

export type QuarterTurn = 0 | 90 | 180 | 270;

export type LabelMode = 'production' | 'value' | 'name' | 'mpn' | 'supplier' | 'footprint';

export interface RenderOptions {
	side: Side;
	mode: LabelMode;
	markDnp: boolean;
	showDesignator: boolean;
	appendRating: boolean;
	showNote: boolean;
	minFont: number;
	/** 底层是否按从背面查看做左右镜像。 */
	mirrorBottom: boolean;
	rotation: QuarterTurn;
	/** 位号字母前缀。命中的元件不进入图纸和导出。 */
	hiddenPrefixes: string[];
}

export interface PartOverride {
	text?: string;
	dnp?: boolean;
}

export interface PartView {
	id: string;
	designator: string;
	text: string;
	/** 实际不贴装，与“是否画叉”无关。 */
	dnp: boolean;
	layer: number;
	/** 没有稳定元件值。不随文字模式或手工改字变化。 */
	missing: boolean;
	groupKey: string;
	groupLabel: string;
	batchable: boolean;
	manual: boolean;
	hidden: boolean;
	/** 当前图纸里画出来了。隐藏或另一面为 false。 */
	onSheet: boolean;
	placed: boolean;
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
	groups: ValueGroup[];
	progress: PlacementProgress;
}
