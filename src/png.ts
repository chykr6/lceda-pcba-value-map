import type { PngScale } from './model';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export function pngPixelSize(width: number, height: number, scale: PngScale): { width: number; height: number } {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
		throw new Error('PNG 图纸尺寸无效');
	if (scale !== 2 && scale !== 3)
		throw new Error('PNG 倍数只支持 2 或 3');
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

/** 只读取 IHDR。尺寸不符时调用方必须拒绝保存。 */
export function readPngSize(bytes: Uint8Array): { width: number; height: number } {
	if (bytes.length < 24)
		throw new Error('PNG 数据过短');
	for (let i = 0; i < PNG_SIGNATURE.length; i++) {
		if (bytes[i] !== PNG_SIGNATURE[i])
			throw new Error('PNG 文件头无效');
	}
	const type = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
	if (type !== 'IHDR')
		throw new Error('PNG 缺少 IHDR');
	const width = readU32(bytes, 16);
	const height = readU32(bytes, 20);
	if (width < 1 || height < 1)
		throw new Error('PNG 尺寸无效');
	return { width, height };
}

export function isPngScale(value: unknown): value is PngScale {
	return value === 2 || value === 3;
}

/** 只含 IHDR 的尺寸探针，用来核对 2×/3×，不是可显示的完整图片。 */
export function pngWithIHDR(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(24);
	bytes.set(PNG_SIGNATURE, 0);
	bytes[11] = 13;
	bytes[12] = 73;
	bytes[13] = 72;
	bytes[14] = 68;
	bytes[15] = 82;
	writeU32(bytes, 16, width);
	writeU32(bytes, 20, height);
	return bytes;
}

function writeU32(bytes: Uint8Array, offset: number, value: number): void {
	bytes[offset] = (value >>> 24) & 0xFF;
	bytes[offset + 1] = (value >>> 16) & 0xFF;
	bytes[offset + 2] = (value >>> 8) & 0xFF;
	bytes[offset + 3] = value & 0xFF;
}

function readU32(bytes: Uint8Array, offset: number): number {
	return ((bytes[offset] ?? 0) * 0x1000000)
		+ ((bytes[offset + 1] ?? 0) * 0x10000)
		+ ((bytes[offset + 2] ?? 0) * 0x100)
		+ (bytes[offset + 3] ?? 0);
}
