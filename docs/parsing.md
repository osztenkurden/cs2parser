# Parsing demos

[Back to README](../README.md#documentation)

## Creating a reader

A `DemoReader` handles one demo or broadcast. Its options go to the constructor and stay fixed for its lifetime; `parseDemo()` takes only the input.

```ts
import { DemoReader, EntityMode } from 'cs2parser';

const parser = new DemoReader({ entities: EntityMode.GAMEPLAY });
await parser.parseDemo('demo.dem');
```

| Option                                            | Default              | Effect                                                                                  |
| ------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------- |
| `entities`                                        | `EntityMode.NONE`    | What entities to store; see [Entity Modes](#entity-modes). The reader's type follows it |
| `decryptionKey`                                   | none                 | 16-byte public GOTV key for [encrypted chat](encrypted-chat.md)                         |
| `pipeline`                                        | `false`              | Decode entities on a Web Worker; see [Entity Pipeline](#entity-pipeline)                |
| `smokeDensityThreshold`                           | `5`                  | Minimum raw density for smoke `.voxels`; the setter on the reader stays                 |
| `maxSeekBytes`, `maxFullPackets`, `maxFrameBytes` | 32 MiB, 4096, 64 MiB | [Seeking](seeking.md) limits                                                            |
| `<message name>: true \| false`                   | none                 | Force a network message on or off; see [Parse Settings](#parse-settings)                |

The constructor validates its options and throws a `TypeError` or `RangeError` synchronously. `parser.entityMode` returns the mode it was given.

## parseDemo

A single method accepts the inputs below. File paths and Blobs are read on demand.

```ts
// File path (server export)
await parser.parseDemo('demo.dem');

// Browser File or Blob (both exports)
await parser.parseDemo(file);

// Node Readable stream (server export)
await parser.parseDemo(createReadStream('demo.dem'));

// Pre-loaded Uint8Array or Node Buffer (holds the whole file in memory)
await parser.parseDemo(buffer);

// Web Stream (both exports)
await parser.parseDemo(file.stream());
```

Parsing takes ownership of a supplied stream. Early completion, failure, and `cancel()` cancel unread input; cleanup releases the reader lock. Each `DemoReader` handles one demo or broadcast.

All input types return `Promise<ParseOutcome>`. Failures reject; fulfilled outcomes have no error field:

```ts
type ParseOutcome = { status: 'complete' } | { status: 'incomplete' } | { status: 'cancelled' };
```

`complete` means the demo ended normally; `incomplete` means input ended before a complete demo was available (including an empty input or a truncated frame); `cancelled` means parsing was explicitly stopped. Corruption inside a fully available frame is a failure, not incomplete input. No event listener is required to handle failures:

```ts
try {
	const outcome = await parser.parseDemo('demo.dem');
	if (outcome.status !== 'complete') console.warn('Parsing did not finish:', outcome.status);
} catch (error) {
	console.error('Parsing failed:', error);
}
```

### Errors and callbacks

I/O, corrupt data, and decompression failures reject with the original `Error`; non-Error operational failures are normalized to `Error`. Async APIs also reject invalid arguments and reuse/concurrent-parse attempts rather than throwing before returning a promise; passing options to `parseDemo()` rejects with a `TypeError`. Reader options are validated by the constructor, which throws. Synchronous metadata APIs and `cancel()` remain synchronous.

The `end` event carries the exported `ParseEnd` union: a nonfailure outcome (including broadcast `timeout`), or `{ status: 'error', error: unknown }`. The optional diagnostic `error` event carries `{ error: unknown }`. Events are observational; the returned promise is authoritative. On normal completion the fulfilled outcome is the same object as the end notification.

Synchronous application listener exceptions (including game-event, `debug`, `cancel`, and `end` listeners) reject the active operation with the original thrown value, even `undefined`. First failure wins: when reporting an existing failure, exceptions from diagnostic `error` or terminal `end` listeners cannot replace it. An `end` or final `debug` listener can throw after a nonfailure end notification has been committed; the promise then rejects without a second end event.

Terminal state and decoder release do not depend on public `end` listeners. Removing those listeners or prepending one that throws cannot bypass cleanup. Queued notifications are not replayed after a listener throws; undelivered notifications are discarded, except that terminal notification is attempted. Normal EventEmitter behavior still applies: a throwing listener prevents later listeners for that same emission from running. Cleanup does not roll back entity changes or application side effects.

Listeners are synchronous notifications. Returned promises from `async` listeners are **not awaited** or included in the parse promise. Handle their rejections yourself and separately await any application work that must finish after parsing.

### Entity Modes

| Mode                             | Stored entities                                                                  | Round events | Speed                     |
| -------------------------------- | -------------------------------------------------------------------------------- | ------------ | ------------------------- |
| `EntityMode.NONE` (default)      | none                                                                             | no           | fastest                   |
| `EntityMode.GAME_RULES`          | the game rules proxy                                                             | yes          | skips unused values       |
| `EntityMode.GAMEPLAY`            | players, pawns, teams, rules, C4, weapons, grenades and projectiles              | yes          | full gameplay state       |
| `EntityMode.gameplayWith(extra)` | the gameplay classes plus the listed classes, or the classes a predicate accepts | yes          | gameplay plus your extras |
| `EntityMode.ALL`                 | every class, including map and world entities such as `CEnvSky`                  | yes          | slowest                   |

`GAME_RULES` parses the entity bitstream but only stores `CCSGameRulesProxy` properties. This enables synthetic `round_start`/`round_end` events without populating the full entities array.

The reader's TypeScript type follows its mode. Members a mode does not fill are type errors; at runtime they still exist and return empty values:

| Member                                               | `NONE` | `GAME_RULES`     | `GAMEPLAY`       | `gameplayWith(X)` | `ALL`       |
| ---------------------------------------------------- | ------ | ---------------- | ---------------- | ----------------- | ----------- |
| `players` userinfo                                   | yes    | yes              | yes              | yes               | yes         |
| `gameRules`, synthetic round events                  | no     | yes              | yes              | yes               | yes         |
| `playerControllers`, `teams`, `smokes`, `getPlayer*` | no     | no               | yes              | yes               | yes         |
| `event.player`, `event.attackerPlayer`               | no     | no               | yes              | yes               | yes         |
| `entities`, `getEntity`, `findEntities`              | no     | rules proxy only | gameplay classes | gameplay and X    | every class |

```ts
const events = new DemoReader(); // DemoReader<NoneMode>
events.playerControllers; // type error: needs an entity mode with players

const game = new DemoReader({ entities: EntityMode.GAMEPLAY });
game.playerControllers; // Player[]
game.findEntities('CEnvSky'); // type error: CEnvSky is not stored in this mode
```

Functions that accept any reader take `DemoReader` (no type argument) or `CoreReader`, which expose the mode-independent members. Functions that need players take `DemoReader<GameplayMode>`, which accepts gameplay, `gameplayWith` and `ALL` readers:

```ts
import type { DemoReader, GameplayMode } from 'cs2parser';

const tick = (parser: DemoReader) => parser.currentTick;
const names = (parser: DemoReader<GameplayMode>) => parser.playerControllers.map(player => player.name);
```

Mode values are plain frozen objects such as `{ kind: 'gameplay', include: ['CEnvSky'] }`, so they compare, log and serialize cheaply. A predicate cannot be serialized; use a class list for a mode that crosses threads.

| Input                              | Returns                 | Memory |
| ---------------------------------- | ----------------------- | ------ |
| `string` path                      | `Promise<ParseOutcome>` | low    |
| `File` / `Blob` / `DemoByteSource` | `Promise<ParseOutcome>` | low    |
| `Readable` stream                  | `Promise<ParseOutcome>` | low    |
| `Uint8Array` / `Buffer`            | `Promise<ParseOutcome>` | high   |
| `ReadableStream<Uint8Array>`       | `Promise<ParseOutcome>` | low    |

File paths, bytes, Blobs and `DemoByteSource` inputs support [pause, seek and resume](seeking.md). Streams and broadcasts remain sequential.

### Entity Classes

Every class is decoded, created and deleted in every mode above `GAME_RULES`, and appears in `parser.entities`; classes the mode does not store keep an empty `properties` object (typed `UnstoredEntity`).

The gameplay set is a fixed definition: player controllers and pawns, teams, game rules, the player resource, molotov fire (`CInferno`), the planted bomb, every weapon (a class with an item definition index and a clip) and every projectile (a class with a thrower). Field detection picks up new weapon and projectile classes without an update. The `GameplayClassName` type lists the classes known at build time.

```ts
// Read post-processing, sky and fog settings alongside the usual gameplay state.
const parser = new DemoReader({
	entities: EntityMode.gameplayWith(['CPostProcessingVolume', 'CEnvSky', 'CGradientFog'])
});
await parser.parseDemo('demo.dem');
const [volume] = parser.findEntities('CPostProcessingVolume');

// A type-guard predicate narrows the stored classes; a plain predicate types every known class.
const env = new DemoReader({
	entities: EntityMode.gameplayWith((name): name is 'CEnvSky' | 'CGradientFog' => name.startsWith('CEnv'))
});
```

Gameplay classes are always stored, so a selection cannot break player, team, round or smoke helpers. A listed name that does not exist in the demo emits one `debug` message.

### Entity Properties

By default a stored class keeps all its properties. If you know which ones you read, list them in `properties`: the rest are skipped, which makes parsing about a third faster (see [Performance](performance.md#entity-properties)).

```ts
const parser = new DemoReader({
	entities: EntityMode.GAMEPLAY,
	properties: [
		'CCSPlayerPawn.m_szLastPlaceName', // one class
		'm_bInReload' // every stored class that has it
	]
});
parser.on('tickend', () => {
	for (const player of parser.playerControllers) {
		player.health; // helpers need nothing listed
		player.pawn?.entity?.properties['CCSPlayerPawn.m_szLastPlaceName'];
		player.pawn?.entity?.properties['CCSPlayerPawn.m_iTeamNum']; // type error: not listed
	}
});
```

- A name is a key of `entity.properties`, or its end after any dot: `m_vecOrigin.m_vecX` selects the X offset of every position, and a bare `m_vecX` also selects velocities. Arrays and vectors are selected as a whole.
- Helpers (`Player`, `PlayerPawn`, `Team`, `GameRules`, `SmokeHelper`), inventories and synthetic events work the same with any list, even an empty one. The properties they read are stored too, but the types show only the listed ones.
- Your own `EntityHelper` subclasses are different: `this.prop()` accepts every property of the class, so list what they read.
- The types also follow the list in functions that infer the reader's type. `DemoReader<GameplayMode>` and `Player` accept these readers and helpers but show every property. A list typed `string[]` leaves the types unfiltered.
- If no class in the demo has a listed property, parsing rejects with an error that names it. Property names can change between game versions, so a list for older demos may need its own names.
- The option works with every input, the pipeline and seeking, and has no effect with `EntityMode.NONE`.

### Entity Pipeline

`pipeline: true` decodes entity data on a [Web Worker](https://developer.mozilla.org/docs/Web/API/Worker) while the main thread keeps reading the demo, then applies the results in order. Events, entity state and their order are the same as a sequential parse; on a full match with `EntityMode.GAMEPLAY` it saves roughly 10-25%, more on longer demos. It is off by default and has no effect with `EntityMode.NONE` or HTTP broadcasts.

```ts
const parser = new DemoReader({
	entities: EntityMode.GAMEPLAY,
	pipeline: true
});
await parser.parseDemo('demo.dem');
```

- It needs the global `Worker`: browsers and Bun have it; Node.js needs `--experimental-web-worker` (Node 26). Without it the constructor throws a `TypeError`.
- `pause()` and seeking are not available during a pipelined parse.
- Delivery runs behind reading by up to about a thousand ticks, and messages are selected when they are read, so a listener added from inside another listener can miss events in that window. Add listeners before parsing.
- The worker loads from `entityWorker.mjs` next to the parser. A bundler that relocates the parser can be pointed at the `cs2parser/entity-worker` export, e.g. with Vite: `import workerUrl from 'cs2parser/entity-worker?worker&url'` and `pipeline: { workerUrl }`.

### Parse Settings

Network messages are decoded when something is listening for them, so most of the
time there is nothing to configure — see [Network Messages](network-messages.md#network-messages).

The constructor also accepts one optional boolean per message name, for the two cases
subscription can't express:

| Option             | Effect                                            |
| ------------------ | ------------------------------------------------- |
| `<message>: true`  | Decode the message even with no listener attached |
| `<message>: false` | Skip the message even if a listener is attached   |

```ts
// Usually all you need:
const parser = new DemoReader({ entities: EntityMode.GAMEPLAY });
parser.on('svc_VoiceData', data => {});
await parser.parseDemo('demo.dem');

// Force a message off, even though something is listening:
const quiet = new DemoReader({
	entities: EntityMode.GAMEPLAY,
	svc_UserCmds: false
});
```

## Reader State

`DemoReader` exposes a handful of live properties that update during parsing. They're useful inside game-event handlers or low-level listeners.

| Member              | Type                      | Description                                                                                                                                                                 |
| ------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `header`            | `CDemoFileHeader \| null` | Populated after the first `'header'` event                                                                                                                                  |
| `entities`          | `EntitySlot<M>[]`         | Sparse array indexed by entity ID. Stored classes are `TypedEntity`, other live entities `UnstoredEntity` with empty properties; `undefined` slots mean the entity was deleted or never existed. Not on `NONE` readers |
| `currentTick`       | `number`                  | Tick currently being processed (`-1` before the first frame)                                                                                                                |
| `currentTime`       | `number`                  | `currentTick * tickInterval` — requires `'serverinfo'` to have arrived                                                                                                      |
| `gameEvents`        | `GameEvents`              | Typed emitter for in-game events (see [Game Events](events.md#game-events))                                                                                                          |
| `players`           | `CMsgPlayerInfo[]`        | Userinfo rows from the string table, sparse-indexed by `userid & 0xff`                                                                                                      |
| `playerControllers` | `Player[]`                | All live `CCSPlayerController` entities wrapped as `Player` (modes with players)                                                                                            |
| `teams`             | `Team[]`                  | All live `CCSTeam` entities (modes with players)                                                                                                                     |
| `smokes`            | [`SmokeHelper[]`](smokes.md)           | All live `CSmokeGrenadeProjectile` smoke clouds (modes with players)                                                                                                 |
| `smokeDensityThreshold` | `number` | Minimum raw density for smoke `.voxels` and `.voxelCount`; exclusive, defaults to 5 (constructor option or setter) |
| `gameRules`         | `GameRules \| null`       | Wrapper around the current `CCSGameRulesProxy` entity (every mode but `NONE`)                                                                                               |
| `entityMode`        | `EntityModeValue`         | The mode given to the constructor                                                                                                                                           |

### Cancelling a parse

```ts
const parser = new DemoReader({ entities: EntityMode.GAMEPLAY });

parser.on('tickend', () => {
	if (parser.currentTick >= 1000) parser.cancel();
});

await parser.parseDemo('demo.dem');
```

`cancel()` aborts an in-flight parse. It destroys the underlying stream (if any), emits a `'cancel'` event, and then an `'end'` event with `{ status: 'cancelled' }`. Calling `cancel()` on a reader that has already ended throws; calling `parseDemo()` again returns a rejected promise. A synchronous cancellation listener exception is rethrown to the `cancel()` caller after terminal cleanup is attempted, and also rejects an active parse promise. When calling `cancel()` outside a parsing listener, handle both the synchronous call and the parse promise.
