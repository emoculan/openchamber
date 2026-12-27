# Hook approval review

2026-12-27 · Implementation and verification · Hook management

The review of the integration preview found two cases where a form could expose credential-shaped input or a stale approval could survive a change during notification delivery. The plugin now rejects common access key and authentication header patterns before creating a form and checks the live request again before applying the input. The managed and external bridges share this implementation.

- [Plugin](../../../../packages/web/server/lib/hooks/plugin.ts) and [regressions](../../../../packages/web/server/lib/hooks/plugin.test.js). The tests use synthetic values and pause notification delivery to change the callback, input or directory. The positive control keeps all three unchanged.
- From packages/web, `bun x vitest run server/lib/hooks/plugin.test.js -t 'credential-bearing|after notice delivery'` on the original implementation [failed all seven regressions](before-fix.log), exit 1.
- After the fix and positive control, `bun x vitest run server/lib/hooks server/lib/opencode/external-plugin-bridge.test.js` [passed all 142 cases](feature-bridge.log), exit 0.
- At the root, `bun run check:changed -- --base 975a668a00de358e9ecd621f6cf9c458186574b3` [passed](feature-quality.log), exit 0.

Credential patterns cannot identify arbitrary secrets. Keep credentials out of hook reasons and tool inputs. No user sessions or memory banks were used.

## Integration candidate

2026-12-27 · PR verification · Merge 0804a9cb3b

This review branch contains the local release at `27a7dfec47` and the complete history of `feat/hook-management` at `669b591385`. The published release target was `ad75c5534b`, three commits behind the local release. The PR therefore includes the earlier hook timeline work. The only conflict was [pr-round.js](../../../../.openchamber/workflows/pr-round.js). The file from `bb1568ffe4` retains both coordinator notes and independent review with optional model overrides. Its Git blob is `7abf2e9556459768de88cb9930d3ad0564f1e5b0`. Neither the fork release workflow nor the updater feed changed.

The tested tree was `5fadc7210baa864d3dce3ce59adeefebb4e20067`. Later changes only record verification and trim trailing whitespace in two historical logs. All rows below exited 0. Full logs exclude user-specific paths and ephemeral process identifiers.

| Check | Result |
|---|---|
| `bun run check:changed -- --base ad75c5534b1e857c8ee3ee14078aab19c31db91d` | [Passed](pr-quality.log) across 63 source files with matching keys in 17 locales. |
| In packages/web, `bun x vitest run server/lib/hooks server/lib/opencode/external-plugin-bridge.test.js` | [142 passed](bridge.log). |
| In packages/ui, `bun test --conditions=openchamber-source <file>` for each of the nine files named in the log | [199 passed](ui.log). The DOM harness also reported background network and React act warnings. |
| `bun test --conditions=openchamber-source` with the session knowledge and Agent Memory suites, then routes.http.test.js separately, then the [native fixture](../native-memory-acceptance.mjs) | [276 plus 22 passed](memory.log) with isolated store and worktree checks. |
| `node` with [CBM callbacks](../cbm-v2-acceptance.mjs), [model context](../model-context-acceptance.mjs) and [live OpenCode](../cbm-v2-live-acceptance.mjs), using [these inputs](../CBM-V2-VENDOR-REPAIR.md) | [Callbacks](memory.log) and [provider captures](cbm-live.log) passed. An isolated OpenCode process retained history, switched graph context after a move and retried a failed lookup on the next turn. The graph process and provider used fixtures. |
| `python3 -I -S` on probe.py, model-probe.py and codemode-probe.py in [recovery-hindsight](../recovery-hindsight/manifest.md) | [Passed](hindsight.log) with a loopback memory fixture. Verified tool discovery, direct invocation, Code Mode and opt-out. No live bank writes. |
| `python3 -B -m unittest discover -s .agents/skills/triage-prs/scripts -p 'test_*.py' -q` | [35 passed](triage.log). |
| In packages/electron, `bun run build:web-assets`, `bun run verify:opencode-server`, `bun run bundle:main`, `node ./scripts/package.mjs --linux AppImage --x64 --publish never`, `bun run verify:opencode-server:packaged`, `bun run verify:linux-appimage` and `node ./scripts/verify-update-manifest.mjs dist/latest-linux.yml 2.12.1 dist/OpenChamber-2.12.1-linux-x86_64.AppImage` | [Rebuilt and verified](build.log) with cached matching dependencies, OpenCode 2.6.7 and four native module files. The extra duplicate copy of the compiled PTY module in the earlier build is absent. |
| Actual Linux x64 AppImage with an isolated profile and local provider | [Passed](acceptance.log). [Callback history](callbacks.log) has exactly one post hook. [Pending](pending.png), [new request after rejection](retry.png) and [completed](complete.png) were captured in this build. |

The Linux AppImage SHA-256 is `866eb5afc8c95561a227066cee253453ee21bf95e980f26beffd0f1ef6895ac4`. No application was installed and no release was published.

### Reproducing the desktop run

Use the [two-terminal instructions](../release-readiness-20261227/manifest.md#linux-desktop) and a fresh launcher output file. Cold starts exposed two separate readiness boundaries. The renderer can start before HTTP accepts requests, and HTTP can return 200 while OpenCode has no port. Read the desktop port from the first line of the private launcher output. Before starting [the exercise](../release-readiness-20261227/exercise.mjs), wait for `GET /health` on that loopback port to report `isOpenCodeReady === true` and a nonzero `openCodePort`. The test requires both, a fresh project and a local synthetic provider.

The first rejection blocked the tool. A new form approved one call and returned the expected file. A different session received a new request. The unanswered request expired after 121 seconds from the start of the prompt. Dismissal blocked the last call. The [baseline comparison](../release-readiness-20261227/manifest.md#broader-suite) records four unrelated web test failures on this host. The full web suite was not repeated for this commit.
