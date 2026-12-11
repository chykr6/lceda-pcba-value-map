import type { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import JSZip from 'jszip';

export interface ExtensionManifest {
	name: string;
	version: string;
	uuid: string;
	entry: string;
	images: { logo: string };
}

export function validateVersions(
	pkg: { version: string },
	lock: { version: string; packages: Record<string, { version: string }> },
	extension: ExtensionManifest,
	tag?: string,
): void {
	assert.match(pkg.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, '版本必须是 major.minor.patch');
	assert.equal(extension.version, pkg.version, 'extension.json 与 package.json 版本不一致');
	assert.equal(lock.version, pkg.version, 'package-lock.json 顶层版本不一致');
	assert.equal(lock.packages[''].version, pkg.version, 'package-lock.json 根包版本不一致');
	assert.match(extension.name, /^[a-z0-9-]{5,30}$/, '扩展名称不合法');
	assert.match(extension.uuid, /^[a-z0-9]{32}$/, '扩展 UUID 不合法，不得在打包时自动替换');
	assert.notEqual(extension.uuid, '00000000000000000000000000000000', '扩展 UUID 不能全为零');
	if (tag !== undefined)
		assert.equal(tag, `v${pkg.version}`, '发布 tag 与包版本不一致');
}

export async function validateArchive(data: Buffer, extension: ExtensionManifest): Promise<void> {
	const zip = await JSZip.loadAsync(data, { checkCRC32: true });
	const requiredFiles = [
		'extension.json',
		`${extension.entry.replace(/^\.\//, '')}.js`,
		'iframe/index.html',
		'iframe/app.js',
		extension.images.logo.replace(/^\.\//, ''),
		'README.md',
		'README.en.md',
		'CHANGELOG.md',
		'LICENSE',
	];
	for (const name of requiredFiles) {
		const file = zip.file(name);
		assert.ok(file, `安装包缺少 ${name}`);
		assert.ok((await file.async('uint8array')).length > 0, `安装包内 ${name} 为空`);
	}
	const manifest = JSON.parse(await zip.file('extension.json')!.async('string'));
	assert.deepEqual(manifest, extension, '包内 extension.json 与源文件不一致');
	const html = await zip.file('iframe/index.html')!.async('string');
	assert.match(html, /<script\b[^>]+\bsrc=["']\/iframe\/app\.js["']/i, '预览脚本必须从 /iframe/app.js 加载');
	for (const name of Object.keys(zip.files))
		assert.doesNotMatch(name, /^(?:\.git\/|\.github\/|node_modules\/|src\/|build\/|config\/|docs\/|\.sdk-manifest\.json$|package(?:-lock)?\.json$)/, `安装包误含开发文件 ${name}`);
}
