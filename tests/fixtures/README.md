# Test Fixtures

## Demo Files

Integration tests use the Git-ignored `tests/fixtures/demo.dem`, downloaded by CI from the GitHub release `test-fixtures/v2`. Locally, run:

```sh
./scripts/download-test-fixtures.sh
bun test --timeout 300000
# Or use another recording:
CS2_DEMO_PATH=/path/to/demo.dem bun test --timeout 300000
```

Without a recording, fixture-dependent tests skip; unit tests still run. Bot tests use a separate `tests/fixtures/bot_gameplay.dem` or `CS2_BOT_DEMO_PATH`. Keep `CS2_DEMO_PATH` pointing at the human match when running both.

## Parity Golden

`demo.golden.json` is an independent correctness oracle, not benchmark output:

- Fixture: `test-fixtures/v2/demo.dem`, 329,136,562 bytes, `de_ancient`, final tick 185922.
- SHA-256: `143eb78444727c7a8afa29d807272076d14044fc9d7c233035d0b9a176e70f60`.
- Source: untouched master `57d79fc358203ef384fe61ed3b7f478bd91f8357`, using its native server parser.
- Cross-check: untouched browser branch `01ea98b63792ba88ad2f819a3653d3fa00224bf1` matched all original hashes.
- Expected counts: 202 final ALL-mode entities, 11 userinfo players, 19,836 raw events, and 30 synthetic round starts/ends in entity-enabled modes.

The test hashes the input before selecting the golden. Other recordings receive runtime parity checks, never the wrong release oracle. Both current exports use WASM; comparison against a native-master golden prevents a shared implementation bug from self-validating. Snappy unit tests also retain the native codec as an independent oracle.

`tests/helpers/parity.ts` captures full entity, game-rule, and userinfo state at nine checkpoints and completion, plus the header, tick count, ordered raw events, and synthetic round payloads. Capture is synchronous before mutable state can change; SHA-256 hashing runs afterward. Tagged canonicalization preserves key/array order rules, sparse holes, undefined, BigInts, negative zero, nonfinite floats, and typed-array identity; Buffer normalizes to Uint8Array. Cyclic helpers and unsupported objects are rejected rather than silently omitted.

Integration parity uses six full parses: all three entity modes through the server
path and one browser input per mode (bytes, small chunks, large chunks). The server
`Buffer` and one-chunk `Readable` inputs add two more ALL-mode parses only with
`CS2_FULL_PARITY=1`, which the release workflow sets before publishing; pull-request CI
skips them because the default runs cover their parsing paths on this demo. One-chunk
yielding/cancellation is checked separately.
Playwright keeps the small browser API checks and one ALL-mode fetch-stream deep
comparison in each of Chromium, Firefox and WebKit. To run one engine:
`--project=firefox`.

```sh
CS2_DEMO_PATH=/path/to/demo.dem bun test tests/integration/parser-parity.test.ts --timeout 300000
CS2_DEMO_PATH=/path/to/demo.dem npm run test:browser
```

## Audited Master Differences

Do not replace the original golden with current output to make tests pass. The signed-int32 fix changes exactly three checkpoint leaves, all `CPlantedC4.m_nSourceSoundscapeHash` in ALL mode:

| Tick   | Entity Slot | Master Value | Correct Value | Wire Varint      |
| ------ | ----------- | ------------ | ------------- | ---------------- |
| 98304  | 218         | 393233553    | -1754250095   | `dd ed fd 88 0d` |
| 131072 | 471         | -392516401   | 1754967247    | `9e b3 d5 89 0d` |
| 180000 | 375         | 393233553    | -1754250095   | `dd ed fd 88 0d` |

Master used signed `>> 1` where ZigZag requires unsigned `>>> 1`. The bytes were observed in the untouched master parse; `@bufbuild/protobuf/wire`'s `BinaryReader.sint32()` independently verifies the correct values.

`reviewedCorrections` stores that evidence and three replacement whole-snapshot hashes, computed by cloning master's checkpoint entities, verifying the old class/property/value, and changing only the proven leaf.

`tickBoundaryCorrections` records a second audited fix: tick observers now run before the next tick mutates entities. Previously, checkpoint entities included the next tick's changes, and synthetic round events fired one tick early. All 60 round-event payloads are unchanged; their ticks increase by one (for example, the first start moves from 64 to 65). Final state, game-rule checkpoints, player mappings, raw events, and counts are unchanged.

These corrected hashes come from pre-seeking commit `d042991c4088ef27f01ca7ac1f31e0ec7ac0ac2c`, which already includes the signed-int32 fix. To reproduce them, add only `this.flush()` immediately after `this.enqueueEvent('tickstart', this.currentTick)` in `ParseSession.readFrame()`, then parse the exact fixture with `captureParity()`. The unmodified commit matches the original oracle plus the signed-int32 corrections; the single-line fix matches the current parser's detailed entities and round payloads. Tests overlay its nine ALL-mode checkpoint hashes and synthetic-event hashes for both entity-enabled modes, retaining all other original expectations. `tests/unit/tick-boundaries.test.ts` checks creation/deletion visibility independently of these hashes.

`serializerVectorCorrections` records the serializer-vector length fix from commit `a47dcd2c7c79bdecaa507b0ee0a35d451fbc46cc`. Comparing all nine checkpoints and final state with serializer-vector resizing disabled showed only absent vectors becoming empty arrays and stale trailing elements being truncated; retained elements matched. Disabling resizing reproduced the previous corrected golden exactly. The new hashes were captured from that commit using `captureParity()` on the exact fixture. Tests overlay only ALL-mode entity hashes; counts, game rules, players, headers, ticks, and events retain their previous expectations. `tests/unit/entityParser.test.ts` independently checks shrinking, clearing, and regrowing serializer vectors through direct, event, and WASM paths.

`observerPawnLeakCorrection` records the removal of a leaked key from commit `c337948ef9070afdf89d8db0b15fbffd2b1b2258`. The old serializer-name allowlist traversed the nested `CCSPlayer_PingServices` serializer on its own, so `CCSObserverPawn` entities kept one unprefixed key, `CCSPlayer_PingServices.m_hPlayerPing`, although their class was never traversed. The audit took the prior output at all nine checkpoints and the final state, removed only that key from observer pawns (100 removals), and confirmed the result is byte-identical to the current canonical output. `scripts/audit-observer-leak.ts` reproduces it: run it with `--strip-leak` in a checkout of the prior commit and without the flag in the current tree, then compare the texts. Tests overlay only ALL-mode entity hashes.

`simulationTimeScaleCorrection` records decoding `m_flSimulationTime` / `m_flAnimTime` as server ticks × 1/64 (CS2's tick interval) instead of × 1/30, which read about 2.13× too large. The audit took the prior output at all nine checkpoints and the final state, recovered each of the 908 values' tick count as `round(v × 30)` (each checked to be an exact 1/30 multiple), re-decoded it as ticks × 1/64, and confirmed the result is byte-identical to the current canonical output. `scripts/audit-simtime-correction.ts` reproduces it: run it with `--rescale` in a checkout of the prior commit and without the flag in the current tree, then compare the hashes. Tests overlay only ALL-mode entity hashes.

`playerInfoClanFieldsCorrection` records the proto regeneration in commit `c70b10006fbf65a61c61e0baf10b9b01d70e4579`, where `CMsgPlayerInfo` gained `clan_member` (9) and `clan_officer` (10). The generated decoder creates both keys on every player entry. On this fixture all 105 userinfo entries omit those fields on the wire, so both values are `undefined`; an independent `@bufbuild/protobuf` reader confirms that for every entry. Removing only those two keys from `parser.players` reproduces the golden players hashes at all nine checkpoints and the final state in every mode. `scripts/audit-playerinfo-clan-fields.ts` runs both checks on the fixture and prints the corrected hashes. Tests overlay only players hashes, in all three modes, because player info does not depend on the entity mode.

`gameplayClassSetCorrection` records v3's explicit gameplay class set. The golden `ALL` mode is v2's default gameplay filter, which v3 calls `EntityMode.GAMEPLAY`; v2 chose its classes with a name regex, v3 with a named list plus field detection (weapons have an item definition index and a clip, projectiles have a thrower). On this fixture the new set stops storing `CVoteController`, `CPlayerVisibility`, `CPlayerSprayDecal` and the four `CCSGO_TeamIntro*` / `CCSGO_TeamSelect*` position classes, and adds `CItem_Healthshot`, which has no instances here. The audit took the prior commit's every-class output (`EntityMode.ALL` with `entityClasses: 'all'`) at all nine checkpoints and the final state, emptied the properties of every class outside the new set, and confirmed the result is byte-identical to the current `EntityMode.GAMEPLAY` output. `scripts/audit-gameplay-classes.ts` reproduces it: run it in the current tree (it writes the demo's gameplay class list), then with `--strip` in a checkout of the prior commit, and compare the hashes. Tests overlay only ALL-mode entity hashes.

To reproduce the oracle, use the exact fixture and a clean checkout of the recorded master commit with `captureParity()` from the helper above, then compare against `golden.modes`. Derive correction hashes only after auditing the corresponding behavior change against the prior snapshots. Additional differences require investigation, not a broader exclusion or blind golden refresh.
