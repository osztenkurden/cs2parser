import { defineConfig } from 'tsdown';

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		browser: 'src/browser.ts',
		// Opt-in entity pipeline worker, loaded by URL next to the chunk that starts it.
		entityWorker: 'src/parser/entities/entityWorker.ts'
	},
	platform: 'neutral',
	fixedExtension: true,
	deps: { neverBundle: [/^node:/] },
	target: 'es2022',
	outDir: 'dist'
});
