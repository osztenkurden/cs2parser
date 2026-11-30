# Migration Guide

## Migrating to 3.0

Three connected changes:

1. Parse options move from `parseDemo()` / `parseHttpBroadcast()` into the `DemoReader` constructor.
2. `EntityMode` values select classes too, replacing the separate `entityClasses` option. `EntityMode.ALL` now means every class.
3. `DemoReader` is typed by its entity mode, so members a mode does not fill are type errors instead of silently empty values.

Old call styles fail loudly: passing options to `parseDemo()` rejects, and numeric modes or `entityClasses` throw from the constructor, each with a message pointing here.

### Options move to the constructor

| Option                                                                | 2.x location                      | 3.0 location                         |
| --------------------------------------------------------------------- | --------------------------------- | ------------------------------------ |
| `entities`, `entityClasses`                                           | `parseDemo`, `parseHttpBroadcast` | constructor, as one `entities` value |
| Message settings such as `svc_UserCmds`                               | `parseDemo`, `parseHttpBroadcast` | constructor                          |
| `decryptionKey`, `pipeline`                                           | `parseDemo`, `parseHttpBroadcast` | constructor                          |
| Seek limits such as `maxFullPackets`, `maxSeekBytes`, `maxFrameBytes` | `parseDemo`                       | constructor                          |
| `smokeDensityThreshold`                                               | setter on the reader              | constructor, setter kept             |
| Broadcast transport: `fetcher`, `deltaRetryInterval`, `deltaThrottle` | `parseHttpBroadcast`              | stays per call                       |
| `stream`                                                              | `parseDemo`, already ignored      | removed                              |

**Entities, message settings, decryption key and seek limits.** Before:

```ts
const parser = new DemoReader();
await parser.parseDemo('demo.dem', {
	entities: EntityMode.ALL,
	svc_UserCmds: false,
	decryptionKey,
	maxSeekBytes: 64 * 1024 * 1024
});
```

After:

```ts
const parser = new DemoReader({
	entities: EntityMode.GAMEPLAY,
	svc_UserCmds: false,
	decryptionKey,
	maxSeekBytes: 64 * 1024 * 1024
});
await parser.parseDemo('demo.dem');
```

**Smoke density threshold.** Before: `parser.smokeDensityThreshold = 10;`. After: `new DemoReader({ entities: EntityMode.GAMEPLAY, smokeDensityThreshold: 10 })`. The setter still works.

**Broadcasts.** Reader options go to the `DemoReader`; `parseHttpBroadcast()` and `HttpBroadcastReader` keep only transport options (`fetcher`, `deltaRetryInterval`, `deltaThrottle`, `maxDeltaRetries`, `maxFullRetries`, `signal`, `onFragmentError`, `gameEventDescriptors`). Before:

```ts
await new DemoReader().parseHttpBroadcast(url, { entities: EntityMode.ALL, deltaThrottle: 500 });
```

After:

```ts
await new DemoReader({ entities: EntityMode.GAMEPLAY }).parseHttpBroadcast(url, { deltaThrottle: 500 });
// or
const broadcast = new HttpBroadcastReader(new DemoReader({ entities: EntityMode.GAMEPLAY }), url, {
	deltaThrottle: 500
});
```

**`stream`.** It had no effect since 2.x; delete it. Passing it to the constructor throws.

**Validation is synchronous.** 2.1 made invalid arguments reject the parse promise. Option validation now happens in the constructor, which throws `TypeError` or `RangeError` synchronously:

```ts
// Before: rejected
await new DemoReader().parseDemo('demo.dem', { decryptionKey: new Uint8Array(3) }).catch(onError);
// After: throws
try {
	new DemoReader({ decryptionKey: new Uint8Array(3) });
} catch (error) {
	onError(error);
}
```

Parse failures (I/O, corrupt data, listener exceptions) still reject the parse promise, as in 2.1. Passing anything as a second argument to `parseDemo()` rejects with a `TypeError`; broadcast calls throw when given reader options.

`ParseOptions` is now `ReaderOptions`. Options are fixed for the reader's lifetime; there is no setter for `entities`. Read the mode back from `parser.entityMode`.

### EntityMode selects classes

`EntityMode` is no longer a numeric enum. Its values are frozen objects, plus a builder for extra classes:

| 2.x                                              | 3.0                              |
| ------------------------------------------------ | -------------------------------- |
| `entities: EntityMode.NONE` or omitted           | `EntityMode.NONE` (the default)  |
| `entities: EntityMode.ONLY_GAME_RULES`           | `EntityMode.GAME_RULES`          |
| `entities: EntityMode.ALL`                       | `EntityMode.GAMEPLAY`            |
| `entities: EntityMode.ALL, entityClasses: 'all'` | `EntityMode.ALL`                 |
| `entities: EntityMode.ALL, entityClasses: [...]` | `EntityMode.gameplayWith([...])` |
| `entities: EntityMode.ALL, entityClasses: fn`    | `EntityMode.gameplayWith(fn)`    |

Before and after, row by row:

```ts
// NONE (unchanged, still the default)
new DemoReader().parseDemo('demo.dem'); // 2.x and 3.0 alike

// Game rules only
await new DemoReader().parseDemo('demo.dem', { entities: EntityMode.ONLY_GAME_RULES }); // 2.x
await new DemoReader({ entities: EntityMode.GAME_RULES }).parseDemo('demo.dem'); // 3.0

// Gameplay classes
await new DemoReader().parseDemo('demo.dem', { entities: EntityMode.ALL }); // 2.x
await new DemoReader({ entities: EntityMode.GAMEPLAY }).parseDemo('demo.dem'); // 3.0

// Every class
await new DemoReader().parseDemo('demo.dem', { entities: EntityMode.ALL, entityClasses: 'all' }); // 2.x
await new DemoReader({ entities: EntityMode.ALL }).parseDemo('demo.dem'); // 3.0

// Gameplay plus named classes
await new DemoReader().parseDemo('demo.dem', { entities: EntityMode.ALL, entityClasses: ['CEnvSky'] }); // 2.x
await new DemoReader({ entities: EntityMode.gameplayWith(['CEnvSky']) }).parseDemo('demo.dem'); // 3.0

// Gameplay plus a predicate
await new DemoReader().parseDemo('demo.dem', { entities: EntityMode.ALL, entityClasses: n => n.startsWith('CEnv') }); // 2.x
await new DemoReader({ entities: EntityMode.gameplayWith(n => n.startsWith('CEnv')) }).parseDemo('demo.dem'); // 3.0
```

**`ALL` changed meaning.** A 2.x `EntityMode.ALL` left unchanged now stores every class. Nothing goes missing, but parsing is slower; switch to `EntityMode.GAMEPLAY` to keep the 2.x workload.

**The gameplay set is an explicit definition.** 2.x chose gameplay classes with a name pattern. 3.0 stores named classes (player controllers and pawns, teams, game rules, the player resource, molotov fire and the planted bomb), weapons (an item definition index and a clip) and projectiles (a thrower), and picks up new weapon and projectile classes automatically. Stray pattern matches are no longer stored, among them `CFogController`, `CVoteController`, `CPlayerPing`, `CPlayerVisibility`, `CPlayerSprayDecal`, `CMapVetoPickController`, `CTonemapController2`, `CEnvVolumetricFogController`, `CCSCustomPlayerCamera` and the `CCSGO_TeamIntro*` / `CCSGO_TeamSelect*` positions. `CItem_Healthshot` is now stored. If you read one of the dropped classes, add it: `EntityMode.gameplayWith(['CFogController'])`. The `GameplayClassName` type lists the set.

Mode values are plain objects such as `{ kind: 'gameplay', include: ['CEnvSky'] }`, so they compare, log and serialize cheaply. A `gameplayWith` predicate cannot be serialized; use a class list for a mode that crosses threads.

### Reader types follow the mode

`new DemoReader(options)` returns `DemoReader<M>` for the mode it was given. Members a mode does not fill disappear from the type:

| Member                                               | `NONE` | `GAME_RULES`     | `GAMEPLAY`       | `gameplayWith(X)` | `ALL`       |
| ---------------------------------------------------- | ------ | ---------------- | ---------------- | ----------------- | ----------- |
| `players` userinfo                                   | yes    | yes              | yes              | yes               | yes         |
| `gameRules`, synthetic round events                  | no     | yes              | yes              | yes               | yes         |
| `playerControllers`, `teams`, `smokes`, `getPlayer*` | no     | no               | yes              | yes               | yes         |
| `event.player`, `event.attackerPlayer`               | no     | no               | yes              | yes               | yes         |
| `entities`, `getEntity`, `findEntities`              | no     | rules proxy only | gameplay classes | gameplay and X    | every class |

```ts
const events = new DemoReader();
events.playerControllers; // 2.x: [] at runtime. 3.0: type error, needs an entity mode with players

const game = new DemoReader({ entities: EntityMode.GAMEPLAY });
game.findEntities('CEnvSky'); // 2.x: [] at runtime. 3.0: type error, CEnvSky is not stored
new DemoReader({ entities: EntityMode.gameplayWith(['CEnvSky']) }).findEntities('CEnvSky'); // typed
```

The runtime stays forgiving: hidden members still exist and return empty values, so JavaScript callers are unaffected.

**Functions that take a reader.** Annotate with the mode they need. `DemoReader` with no type argument (or `CoreReader`) accepts any reader and exposes the mode-independent members; `DemoReader<GameplayMode>` accepts gameplay, `gameplayWith` and `ALL` readers:

```ts
import { DemoReader, type GameplayMode } from 'cs2parser';

// Before
function scoreboard(parser: DemoReader) {
	return parser.playerControllers.map(player => [player.name, player.kills]);
}
// After
function scoreboard(parser: DemoReader<GameplayMode>) {
	return parser.playerControllers.map(player => [player.name, player.kills]);
}
function ticks(parser: DemoReader) {
	return parser.currentTick; // any reader
}
```

**Game events.** `player`, `attackerPlayer` and the other resolved player fields exist on `parser.gameEvents` payloads only in modes with players. In other modes use the raw `userid` / `attacker` fields with `parser.players`.

**Entity helpers.** `EntityHelper<C>` subclasses need a reader that stores `C`:

```ts
class Sky extends EntityHelper<'CEnvSky'> {}
new Sky(new DemoReader({ entities: EntityMode.gameplayWith(['CEnvSky']) }), id); // ok
new Sky(new DemoReader({ entities: EntityMode.GAMEPLAY }), id); // type error
```

**`parser.entities`.** Slots of stored classes are `TypedEntity<K>`; other live entities are `UnstoredEntity`, with empty `properties`. Narrow with `isEntityClass(entity, 'CCSPlayerController')` as before.

**Removed exports.** `ParseOptions` (use `ReaderOptions`) and `EntityClassFilter`. New exports: `ReaderOptions`, `EntityModeValue`, `NoneMode`, `GameRulesMode`, `GameplayMode`, `AllMode`, `StoredClass`, `GameplayClassName`, `CoreReader`, `UnstoredEntity`, `ReaderStoring` and related reader types.

### Inventory snapshots are shared and frozen

`player.inventory` and the `inventory_snapshot` event return the stored snapshot, frozen, instead of a fresh copy per read. The types were already read-only, so typed code is unaffected; JavaScript that edits a snapshot now throws in strict mode. Copy it first: `structuredClone(player.inventory)`. Reading the getter every tick no longer clones the inventory, which on a full match took more CPU than parsing itself.

## Breaking Async Parsing Contract (2.1.0)

All async parsing APIs now reject on failure, including I/O, corrupt data,
decompression, synchronous application callbacks, and invalid usage. There is
no required `error` listener and no fulfilled error result.

- `parseDemo()` returns exported `ParseOutcome`: `{ status: 'complete' } | { status: 'incomplete' } | { status: 'cancelled' }`.
- `parseHttpBroadcast()` and `HttpBroadcastReader.run()` return exported `BroadcastOutcome`: `{ status: 'complete' } | { status: 'cancelled' } | { status: 'timeout' }`, not `void` or an error terminus.
- `HttpBroadcastReader.start()` returns exported `BroadcastStartOutcome`: `{ status: 'ready' } | BroadcastOutcome`. Fatal signup/full/initial-delta failures now reject immediately. Completion or cancellation during startup needs no `run()` call.
- `end` carries exported `ParseEnd`: nonfailure outcomes plus `{ status: 'error', error: unknown }`. Replace `incomplete`, `reason`, and optional `error` checks with a `status` switch. `EndReason` and `BroadcastTerminus` are removed, without aliases.
- The promise is authoritative. If a completion listener throws, it rejects even though a nonfailure end notification was already emitted. Reporting listeners cannot replace an existing failure: first failure wins. Async listener promises remain ignored.
- Async metadata reads already reject and retain that behavior. Synchronous metadata reads and `cancel()` still throw synchronously.

**Before (2.0.0):** check returned errors as well as exceptions.

```ts
try {
	const result = await parser.parseDemo('demo.dem');
	if (result.error) console.error('Parsing failed:', result.error);
	else if (result.incomplete) console.warn(result.reason ?? 'incomplete');
} catch (error) {
	console.error('Parsing failed:', error);
}
```

**After:** handle all failures in `catch`; inspect only nonfailure outcomes.

```ts
try {
	const outcome = await parser.parseDemo('demo.dem');
	if (outcome.status !== 'complete') console.warn(outcome.status);
} catch (error) {
	console.error('Parsing failed:', error);
}
```

Broadcast startup now explicitly reports readiness:

```ts
const started = await broadcast.start();
const outcome = started.status === 'ready' ? await broadcast.run() : started;
```

See [parsing](docs/parsing.md) and [broadcast lifecycle](docs/http-broadcast.md)
for cancellation, timeout, cleanup, and callback details.

## Migrating From 1.x

## Metadata

**Before:** synchronous server metadata calls. **After:** the same names remain synchronous; use the matching `Async` methods only when you want promises.

```ts
import { DemoReader } from 'cs2parser';

const path = 'demo.dem';
// Before and after: no change needed for synchronous callers.
const header = DemoReader.parseHeader(path);
const serverInfo = DemoReader.parseServerInfo(path);
const fileInfo = DemoReader.parseFileInfo(path);

// After: optional async reads; likewise parseServerInfoAsync / parseFileInfoAsync.
const asyncHeader = await DemoReader.parseHeaderAsync(path);
```

Unsuffixed methods accept paths, `Buffer`, or `Uint8Array`, return metadata or `null`, and throw synchronously. They block the calling thread; use them in batch jobs/workers. Blob/File inputs require `*Async`, which rejects on errors. Browser metadata exposes only `*Async`. `parseDemo()` stays async; `stream: false` selects larger chunks, not synchronous parsing.

## Other Changes

- **Progress:** before `reader.on('progress', fraction => show(fraction))`; after `reader.on('progress', bytes => show(bytes / totalBytes))`. Unread trailers can leave the fraction below 1.
- **Bytes:** before `bytes.toString('utf8')` on a Buffer; after `new TextDecoder().decode(bytes)` on a `Uint8Array`.
- **Messages:** before `reader.parseDemo(path, { svc_VoiceData: true })` enabled decoding; after `reader.on('svc_VoiceData', onVoice)` before parsing enables it automatically. Flags remain available for explicit overrides.
- **Emitter:** the reader uses a bundled emitter with Node-style `on`/`once`/`off`/`prependListener` and `newListener`/`removeListener` meta-events. It has no listener-count limit, so `setMaxListeners`/`getMaxListeners` and `EventEmitter.defaultMaxListeners` are gone. It does not support Node's native `instanceof` assumptions, `errorMonitor`, or `captureRejections`; catch async-listener failures explicitly, e.g. `task().catch(onError)`.
- **Browser:** before the Node-only `import { DemoReader } from 'cs2parser'`; after browser code uses `import { DemoReader } from 'cs2parser/browser'` and `await DemoReader.parseHeaderAsync(file)`. Server imports stay unchanged; both exports use embedded WASM instead of native addons. See [browser/CSP requirements](README.md#browser).

## Server Metadata Timings

**Median milliseconds per 5,000 calls; `*Async` / unsuffixed (sync).** Five fresh processes per case, 1,000 warmup calls, sequential shuffled runs. Same 329 MB `test-fixtures/v2/demo.dem`, warm filesystem cache, Linux ARM64; measured 2026-09-09 using the built **server** export before this naming change. Imports, byte-buffer loading, and warmup are excluded; path timings include I/O. Decoding and I/O implementations are unchanged.

| Runtime      | Helper            |       File Path | In-Memory Bytes |
| ------------ | ----------------- | --------------: | --------------: |
| Node 22.23.2 | `parseHeader`     |   1027.5 / 44.8 |     17.4 / 12.0 |
| Node 22.23.2 | `parseServerInfo` |  3692.2 / 339.9 |   259.9 / 236.1 |
| Node 22.23.2 | `parseFileInfo`   |   1336.1 / 39.6 |      14.4 / 8.8 |
| Bun 1.3.14   | `parseHeader`     |    953.1 / 25.7 |      11.2 / 6.3 |
| Bun 1.3.14   | `parseServerInfo` | 4863.6 / 2627.3 | 1862.7 / 2488.4 |
| Bun 1.3.14   | `parseFileInfo`   |   1224.1 / 22.6 |       7.6 / 2.6 |

Path gains include bypassing Blob/async I/O overhead, not just promises. **Sync is not universally faster:** buffered server-info decoding was slower on Bun here. These are repeated metadata queries, not full-demo or cold-disk speedups; measure your workload.
