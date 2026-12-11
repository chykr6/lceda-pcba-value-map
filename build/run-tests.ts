import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import fs from 'fs-extra';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const outDir = path.join(rootDir, 'dist-test');

async function main(): Promise<void> {
	const entries: string[] = [];
	for (const dir of ['src', 'build']) {
		const files = (await fs.readdir(path.join(rootDir, dir)))
			.filter(name => name.endsWith('.test.ts'))
			.sort();
		entries.push(...files.map(name => `${dir}/${name}`));
	}
	if (!entries.length)
		throw new Error('未找到任何 *.test.ts');

	await fs.emptyDir(outDir);

	let failed = 0;
	for (const entry of entries) {
		const infile = path.join(rootDir, entry);
		const outfile = path.join(outDir, entry.replace(/\.ts$/, '.mjs'));
		await esbuild.build({
			entryPoints: [infile],
			bundle: true,
			platform: 'node',
			format: 'esm',
			outfile,
			logLevel: 'silent',
			packages: 'external',
		});
		const result = spawnSync(process.execPath, [outfile], {
			cwd: rootDir,
			encoding: 'utf8',
			env: process.env,
		});
		if (result.stdout)
			process.stdout.write(result.stdout);
		if (result.stderr)
			process.stderr.write(result.stderr);
		if (result.status !== 0) {
			failed += 1;
			console.error(`[FAIL] ${entry} (exit ${result.status ?? 'null'})`);
		}
		else {
			console.log(`[PASS] ${entry}`);
		}
	}

	if (failed)
		process.exit(1);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
