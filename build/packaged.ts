import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';

import extensionConfig from '../extension.json' with { type: 'json' };

import { packageExtension } from './utils.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * 主逻辑方法
 */
async function main() {
	const rootDir = path.join(__dirname, '../');
	const extensionName = extensionConfig.name;
	const extensionVersion = extensionConfig.version;
	const outputDir = path.join(__dirname, 'dist');
	fs.ensureDirSync(outputDir);
	const outputPath = path.join(outputDir, `${extensionName}_v${extensionVersion}.eext`);

	await packageExtension(rootDir, outputPath);
	console.log(`Packaging complete: ${outputPath}`);
}

main().catch((error) => {
	console.error('Packaging failed:', error);
	process.exit(1);
});
