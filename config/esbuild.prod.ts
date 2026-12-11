import process from 'node:process';
import esbuild from 'esbuild';

import common from './esbuild.common.ts';
import { iframeBuild } from './esbuild.iframe.ts';

(async () => {
	const ctx = await esbuild.context(common);
	const iframeCtx = await esbuild.context(iframeBuild);
	if (process.argv.includes('--watch')) {
		await ctx.watch();
		await iframeCtx.watch();
	}
	else {
		await ctx.rebuild();
		await iframeCtx.rebuild();
		process.exit();
	}
})();
