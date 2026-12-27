# Hook management release verification

2026-12-27 · Implementation and verification · OpenChamber hooks

The feature checkout is based on `39e40d6405`. The integration preview uses `fork/release` at `27a7dfec47`. The source snapshot includes the recovered approval work, hook warnings, memory checks and the changes to handle replies. The private test repositories have their own indexes and working trees. The tests did not check out the release branch, publish a build or replace the installed application.

## Integration

The only conflict in `git merge-tree --write-tree --name-only` was `.openchamber/workflows/pr-round.js`, from the separate agent model work. The integration preview used that author's version of this file at `bb1568ffe4`. It accepts optional model choices and retains the coordinator notes from the release branch. This resolution was tested in the preview. It has to be applied at merge time if the branch tips have not changed.

| File version | Blob |
| --- | --- |
| Release | `84f4945da5dc054041d05a36a55cf9a7e9bbbec9` |
| Feature | `cc001897fd7ebe79eb16398e2677b858077d2031` |
| Tested resolution | `7abf2e9556459768de88cb9930d3ad0564f1e5b0` |

Check both file versions before using this resolution. The workflow file can be read with `git show bb1568ffe4:.openchamber/workflows/pr-round.js`. No other workflow file needed a manual resolution. The registered release worktree had a missing directory. The local branch and its objects were readable.

## Runtime results

| Check and command | Result and logs |
| --- | --- |
| `bun run check:changed -- --base <checkout-base>` with the candidate staged | Exit 0 for [feature](feature-quality.log) and [integration](integration-quality.log). All 17 dictionaries have matching keys. The older feature tooling used an 8 GiB Node heap for Knip. |
| `python3 -B -m unittest discover -s .agents/skills/triage-prs/scripts -p 'test_*.py' -q` | 35 passed in the [integration preview](integration-quality.log). |
| `bun x vitest run server/lib/hooks server/lib/opencode/external-plugin-bridge.test.js` in `packages/web` | 134 passed on [feature](feature-bridge.log) and [integration](integration-bridge.log). An external owner disconnect during a pending reply keeps the original input and blocks execution. |
| `bun test --conditions=openchamber-source <file>` per file in `packages/ui` | 199 passed in nine files on [feature](feature-ui.log) and [integration](integration-ui.log). The runs include hooks settings, localized consent, timeline and notice rendering, overview, blocking requests, recovery and notifications. The existing DOM harness reports background fetch and React act warnings. |
| `bun test --conditions=openchamber-source` for the Agent Memory and session knowledge tests, then HTTP routes and the [native fixture](../native-memory-acceptance.mjs) | [Feature](feature-memory.log) had 280 focused and 23 HTTP passes. [Integration](integration-memory.log) had 276 and 22. Both passed the isolated store and worktree fixture. The test now checks persisted flags through create, update and read. This also eliminates the stale test import after release removed a helper. |
| [Codebase Memory callbacks](../cbm-v2-acceptance.mjs) and [reader](../model-context-acceptance.mjs) with the installed reader and vendor sources | Both passed in the memory logs. The reader check creates real temporary directories and expects the repaired callback to retry and follow a moved session. |
| `node cbm-v2-live-acceptance.mjs` with the inputs in the [callback repair record](../CBM-V2-VENDOR-REPAIR.md) | [Passed](model-context.log). A real OpenCode process sent only current graph context to the local fixture provider after a move. The original tool history remained present. After a temporary lookup failure the next prompt contained one graph note. Graph subprocesses were simulated. |
| `python3 -I -S` on the three [Hindsight probes](../recovery-hindsight/manifest.md), with the installed MCP entry point | [Passed](hindsight.log) for discovery, direct model tools and Code Mode. The probes used a loopback fixture, including opt-out and out-of-scope checks. They did not write to a live bank. |

## Cold renderer check

The [first run in the shared feature worktree](worktree-focus.log) passed the 134 server cases but exposed two timing failures. The notice heading was visible before the lazy Markdown export loaded. Both assertions now wait for the real renderer in React's click handler test. No production rendering behavior changed. Three separate Bun processes each ran the notice suite on the [feature copy](notice-ft.log), the [integration copy](notice-rt.log) and the [actual worktree](notice-worktree.log). All nine runs passed. The worktree log also covers a final run of all 199 focused UI cases.

## Linux desktop

[Build log](linux-build.log) for OpenChamber 2.12.1 x64, Bun 1.5.0, Electron 45.8.1 and OpenCode 2.6.7. The build used the existing dependency cache and matching prepared OpenCode, ripgrep, notifier, window blur and node-pty binaries. Web assets and the main bundle were rebuilt. `node ./scripts/package.mjs --linux AppImage --x64 --publish never` ran locally. The later changes in the merged package tree affected only tests.

- `bun run test:architecture` and `bun run test:updater` [passed](electron.log) with 116 passes, one platform-specific skip and no failures. The two real updater download tests used Wayland with a loopback HTTP fixture.
- `verify:opencode-server`, `verify:opencode-server:packaged`, `verify:linux-appimage` and `verify-update-manifest.mjs` [passed](package-verify.log). Five native modules and the update manifest matched the AppImage.
- AppImage SHA-256 is `0413cc554a4f386141323324acccfaf145537d1a84f57b277cfd6df854c44372`.
- [Desktop test](desktop.log) and [callback count](callbacks.log) show that the first rejected glob did not run. Retrying required a different form. The approved call returned the expected file and fired one post hook. A fresh session required its own decision. An unanswered tool approval expired in 120 seconds. Dismissal also blocked the tool. The Codex question gate has a separate lifetime.
- The renderer was checked with the [open form](pending.png), [new request after rejection](retry.png) and [completed call](complete.png). The test uses CDP mouse input. It samples compositor frames so a hidden Wayland surface can finish animations.

To reproduce from the integration root, run [start.mjs](start.mjs) in a terminal with the absolute Wayland socket and local AppImage as arguments. Redirect stdout to a private temporary file and leave it running. In another terminal run [exercise.mjs](exercise.mjs) with that file as its only argument. Run it once per fresh profile. Close the temporary app when finished. The launcher creates a temporary home, project, server and developer port on loopback. The fixture uses a synthetic file and the repository's local provider. The exercise replaces the fixture's hooks only after checking the project and existing hook ids.

## Broader suite

An exploratory full web run on the feature candidate reported 18,403 passes, 19 failures and 210 skips. Fifteen failures disappeared with IPv4-first loopback resolution. The same remaining four cases failed in the [unmodified baseline](baseline.log), [feature](feature-recheck.log) and [integration](integration-recheck.log). They cover the source CLI localhost probe, the npm prefix permission check and two Git worktree archive restores. Both Git cases [passed on Git 2.56.1](git-compatibility.log) on the same Node 26.15.0 host that failed them with Git 2.98.0. No Git, npm or CLI behavior was changed. The complete web suite is not green on this host.

The [earlier recovery record](../RECOVERY-20261227.md) describes a different installed build and its original checks. Historical log whitespace was normalized for Git and the affected log checksums were recomputed. [Checksums](SHA256SUMS) cover this verification directory.
