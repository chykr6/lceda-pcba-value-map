import type esbuild from 'esbuild';

/** IFrame 逻辑单独打包，避免和扩展主线程入口混在一起。 */
export const iframeBuild = {
	entryPoints: ['./src/iframe/app.ts'],
	bundle: true,
	minify: false,
	outfile: './iframe/app.js',
	platform: 'browser',
	format: 'iife',
	target: 'es2022',
	logLevel: 'info',
} satisfies Parameters<(typeof esbuild)['build']>[0];
