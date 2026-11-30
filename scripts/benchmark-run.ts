import fs from 'node:fs';

const [demoPath, method, modeArg] = process.argv.slice(2);
if (process.argv.length !== 5 || !demoPath?.trim()) throw new Error('Expected DEMO METHOD MODE');
if (!['path-stream', 'path-sync', 'buffer', 'stream', 'stream-large', 'web-stream'].includes(method ?? '')) {
	throw new Error(`Unknown parse method: ${method}`);
}
// v3 mode names. ONLY_GAME_RULES is the v2 spelling of GAME_RULES. ALL stores every class; the v2
// ALL workload (its default gameplay class filter) is GAMEPLAY.
const MODES: Record<string, 'NONE' | 'GAME_RULES' | 'GAMEPLAY' | 'ALL'> = {
	NONE: 'NONE',
	GAME_RULES: 'GAME_RULES',
	ONLY_GAME_RULES: 'GAME_RULES',
	GAMEPLAY: 'GAMEPLAY',
	ALL: 'ALL'
};
const mode = Object.hasOwn(MODES, modeArg ?? '') ? MODES[modeArg!] : undefined;
if (!mode) throw new Error(`Unknown entity mode: ${modeArg}`);
const subscriptions = process.env.CS2_BENCH_SUBSCRIPTIONS ?? 'none';
if (!['none', 'death', 'all'].includes(subscriptions)) throw new Error(`Unknown subscriptions: ${subscriptions}`);
// Explicit built entries allow comparisons across revisions without timing imports.
const entry = process.env.CS2_PARSER_ENTRY ?? 'cs2parser';
if (!entry.trim() || /[\0\r\n]/.test(entry)) throw new Error('Invalid parser entry');
const { DemoReader, EntityMode } = await import(entry);
if (typeof DemoReader !== 'function' || !EntityMode) throw new Error(`Invalid parser entry: ${entry}`);
// The entry may be a v2 build: numeric modes passed per parse instead of mode objects in the constructor.
const v3 = typeof EntityMode.GAMEPLAY === 'object';
let readerOptions: { entities: unknown } | undefined;
let parseOptions: Record<string, unknown> | undefined;
if (v3) {
	if (typeof EntityMode[mode] !== 'object') throw new Error(`Invalid parser entry (no EntityMode.${mode}): ${entry}`);
	readerOptions = { entities: EntityMode[mode] };
} else {
	// v2 builds before 2.7 have no class filter: their ALL, so GAMEPLAY here too, stores every class.
	const legacy = { NONE: 'NONE', GAME_RULES: 'ONLY_GAME_RULES', GAMEPLAY: 'ALL', ALL: 'ALL' }[mode];
	if (!Number.isFinite(EntityMode[legacy]))
		throw new Error(`Invalid parser entry (no EntityMode.${legacy}): ${entry}`);
	parseOptions = { entities: EntityMode[legacy] };
	if (mode === 'ALL') parseOptions.entityClasses = 'all';
	// Legacy benchmark spelling; v2 ignores stream:false, and v3 removed the option.
	if (method === 'path-sync') parseOptions.stream = false;
}

const p = new DemoReader(readerOptions);
const parse = (source: unknown) => (parseOptions ? p.parseDemo(source, parseOptions) : p.parseDemo(source));
let completed = false;
let deaths = 0;
if (subscriptions !== 'none') p.gameEvents.on('player_death', () => deaths++);
if (subscriptions === 'all') {
	p.on('anymessage', () => {});
	p.on('usercommand', () => {});
	p.gameEvents.on('gameEvent', () => {});
}
p.on('end', (end: { status: string }) => {
	completed = end.status === 'complete';
});
const start = performance.now();

switch (method) {
	case 'path-stream':
	case 'path-sync':
		await parse(demoPath);
		break;
	case 'buffer':
		await parse(fs.readFileSync(demoPath));
		break;
	case 'stream':
		await parse(fs.createReadStream(demoPath));
		break;
	case 'stream-large':
		await parse(fs.createReadStream(demoPath, { highWaterMark: 4 * 1024 * 1024 }));
		break;
	case 'web-stream': {
		const source = fs.createReadStream(demoPath);
		const iterator = source[Symbol.asyncIterator]();
		await parse(
			new ReadableStream({
				async pull(controller) {
					const { done, value } = await iterator.next();
					if (done) controller.close();
					else controller.enqueue(value);
				},
				async cancel() {
					source.destroy();
					await iterator.return?.();
				}
			})
		);
		break;
	}
	default:
		throw new Error(`Unknown parse method: ${method}`);
}

const ms = performance.now() - start;
if (!completed) throw new Error('Benchmark parse failed or was incomplete');
const mem = process.memoryUsage();
const metrics = {
	ms,
	rssMiB: mem.rss / 1024 ** 2,
	peakRssMiB: process.resourceUsage().maxRSS / 1024,
	heapMiB: mem.heapUsed / 1024 ** 2,
	entities: p.entities.filter(Boolean).length,
	tick: p.currentTick,
	deaths
};
if (!Object.values(metrics).every(Number.isFinite)) throw new Error('Nonfinite benchmark metrics');
console.log(JSON.stringify(metrics));
