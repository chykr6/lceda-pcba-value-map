import type { GroupKind, PlacementProgress, ValueGroup } from './group';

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
	/**
	 * 宿主封装 UUID。空字符串表示没有稳定封装身份。
	 * 同名封装不能据此合并。
	 */
	footprintUuid: string;
	/** 宿主封装所在库 UUID。没有库编号时为空字符串。 */
	footprintLibraryUuid: string;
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

export type LabelTurn = 0 | 90;

export type PngScale = 2 | 3;

export type LabelMode = 'production' | 'value' | 'name' | 'mpn' | 'supplier' | 'footprint';

/** 全局视图偏好。按板保存的标题版本和日期不在这里。 */
export interface ViewPreferences {
	side: Side;
	mode: LabelMode;
	/** 预览与 SVG、PNG 导出使用彩色。A4 打印始终黑白。 */
	color: boolean;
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
	pngScale: PngScale;
	showTitle: boolean;
}

export interface RenderOptions extends ViewPreferences {
	/** 用户填写的板版本。宿主 PCB 信息没有可靠版本字段，空字符串表示留空。 */
	titleVersion: string;
	/** YYYY-MM-DD。空字符串表示导出时用当天日期。 */
	titleDate: string;
}

export interface BoardMeta {
	titleVersion: string;
	titleDate: string;
}

export interface PartOverride {
	text?: string;
	dnp?: boolean;
	/** 缺省自动排版。0 固定水平，90 固定顺时针竖排。 */
	labelRotation?: LabelTurn;
	/**
	 * 板坐标偏移，单位 mil。X 向右、Y 向上。
	 * 记在镜像和整板旋转之前，绘制时再做同样的变换。
	 */
	offsetX?: number;
	offsetY?: number;
	/** 独立字号，SVG 用户单位。缺省则按最小字号自动排。 */
	fontSize?: number;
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
	kind: GroupKind;
	groupKey: string;
	groupLabel: string;
	batchable: boolean;
	manual: boolean;
	hidden: boolean;
	/** 当前图纸里画出来了。隐藏或另一面为 false。 */
	onSheet: boolean;
	placed: boolean;
	/** 稳定封装身份。无 UUID 时每颗独立，不能按名称合并。 */
	footprintKey: string;
	footprintLabel: string;
	footprintBatchable: boolean;
	labelRotation: LabelTurn | null;
	/** 板坐标偏移，单位 mil，位于镜像和旋转之前。没有微调时为 0。 */
	offsetX: number;
	offsetY: number;
	fontSize: number | null;
}

export interface ViewSummary {
	shown: number;
	dnp: number;
	missing: number;
	top: number;
	bottom: number;
}

export interface SheetPage {
	side: 'top' | 'bottom';
	sideLabel: string;
	/** 这一面的黑白打印图纸，不含预览高亮。 */
	svg: string;
	width: number;
	height: number;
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
	pages: SheetPage[];
	/** 标题栏实际使用的日期。未显示标题栏时为空字符串。 */
	resolvedTitleDate: string;
}
