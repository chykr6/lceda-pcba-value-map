import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import extension from '../extension.json' with { type: 'json' };
import lock from '../package-lock.json' with { type: 'json' };
import pkg from '../package.json' with { type: 'json' };
import { validateArchive, validateVersions } from './release.ts';

async function main(): Promise<void> {
	const rootDir = fileURLToPath(new URL('../', import.meta.url));
	const [command, tag] = process.argv.slice(2);
	assert.ok(command === 'version' || command === 'package', '用法: check-release.ts version [vX.Y.Z] | package');
	validateVersions(pkg, lock, extension, tag);

	if (command === 'package') {
		const filename = `${extension.name}_v${extension.version}.eext`;
		const archivePath = `build/dist/${filename}`;
		const data = await fs.readFile(path.join(rootDir, archivePath));
		await validateArchive(data, extension);
		const checksum = createHash('sha256').update(data).digest('hex');
		await fs.writeFile(path.join(rootDir, 'build/dist/SHA256SUMS.txt'), `${checksum}  ${filename}\n`);
		if (process.env.GITHUB_OUTPUT)
			await fs.appendFile(process.env.GITHUB_OUTPUT, `archive=${archivePath}\n`);
		console.log(`已校验安装包及运行资源: ${filename}\nSHA256: ${checksum}`);
	}
	else {
		console.log(`版本一致: ${pkg.version}${tag === undefined ? '' : ` (${tag})`}`);
	}
}

main().catch((error) => {
	console.error('Release validation failed:', error);
	process.exit(1);
});
