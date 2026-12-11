import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import JSZip from 'jszip';

import { validateArchive, validateVersions } from './release.ts';

const extension = {
	name: 'pcba-value-map',
	version: '1.0.4',
	uuid: '0ac9d736958e42c09f11748bb0be6f2b',
	entry: './dist/index',
	images: { logo: './images/logo.png' },
};
const pkg = { version: '1.0.4' };
const lock = { version: '1.0.4', packages: { '': pkg } };

validateVersions(pkg, lock, extension, 'v1.0.4');
assert.throws(() => validateVersions(pkg, lock, extension, 'v1.0.3'), /tag/);
assert.throws(() => validateVersions(pkg, lock, extension, 'v1.0.4-beta'), /tag/);
assert.throws(() => validateVersions(pkg, lock, { ...extension, version: '1.0.3' }), /extension.json/);
assert.throws(() => validateVersions(pkg, { ...lock, version: '1.0.3' }, extension), /顶层版本/);
assert.throws(() => validateVersions(pkg, { ...lock, packages: { '': { version: '1.0.3' } } }, extension), /根包版本/);
assert.throws(() => validateVersions(pkg, lock, { ...extension, uuid: '' }), /UUID/);

function makeArchive(): JSZip {
	const zip = new JSZip();
	zip.file('extension.json', JSON.stringify(extension));
	zip.file('dist/index.js', 'var edaEsbuildExportName = {};');
	zip.file('iframe/index.html', '<script src="/iframe/app.js"></script>');
	zip.file('iframe/app.js', 'console.log("ready");');
	zip.file('images/logo.png', Buffer.from([137, 80, 78, 71]));
	for (const file of ['README.md', 'README.en.md', 'CHANGELOG.md', 'LICENSE'])
		zip.file(file, 'Documentation');
	return zip;
}

await validateArchive(await makeArchive().generateAsync({ type: 'nodebuffer' }), extension);
const missingScript = makeArchive().remove('iframe/app.js');
await assert.rejects(validateArchive(await missingScript.generateAsync({ type: 'nodebuffer' }), extension), /缺少 iframe\/app.js/);
const relativeScript = makeArchive().file('iframe/index.html', '<script src="./app.js"></script>');
await assert.rejects(validateArchive(await relativeScript.generateAsync({ type: 'nodebuffer' }), extension), /\/iframe\/app.js/);
const wrongManifest = makeArchive().file('extension.json', JSON.stringify({ ...extension, version: '1.0.3' }));
await assert.rejects(validateArchive(await wrongManifest.generateAsync({ type: 'nodebuffer' }), extension), /源文件不一致/);
const leakedSources = makeArchive().file('src/index.ts', 'source');
await assert.rejects(validateArchive(await leakedSources.generateAsync({ type: 'nodebuffer' }), extension), /开发文件/);
await assert.rejects(validateArchive(Buffer.from('not a ZIP'), extension));

console.log('发布版本、缺失资源、脚本路径、包内 manifest 和源码排除检查通过');
