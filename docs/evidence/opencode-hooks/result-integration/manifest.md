# Hook results at the end of a turn

2026-12-29 · OpenChamber verification · Base `2c8f3119fa2724878dadcc2e99002e2da88c91de`

## What changed

The [live card](../../../../packages/ui/src/components/chat/SessionStopNotice.tsx) and transcript show the [same public results](../../../../packages/web/server/lib/hooks/DOCUMENTATION.md#timeline-results). The card appears below the completed answer without adding a message to the model inbox. The next real turn can add one copy to history. Older and oversized summaries keep the count. Technical details start closed.

The prompt identity is checked outside the idle handler. A single Hindsight repair can reuse the original identity. If the lookup finishes after another turn or Stop supersedes it, the observer still runs but cannot replace the newer card. The [plugin tests](../../../../packages/web/server/lib/hooks/plugin.test.js) exercise this ordering and the [callback tests](../../../../packages/web/server/lib/hooks/routes.test.js) check that the delivery flag never reaches the command.

## Reproduce

Use a built Linux checkout with its own dependencies, a disposable HOME and temporary directory, Chrome, Bash, Git, Node and Python. The web checks used Bun 1.5.0, Node 26.15.0 and bundled OpenCode 2.6.7. The providers return fixed responses on loopback. The [single-session exercise](solo.mjs) covers a delayed Stop and the [consent exercise](../scoped-consent/exercise.mjs) uses local Git and a simulated `gh` command.

```sh
bun run --cwd packages/sdk build
bun run --cwd packages/account-core build
bun run --cwd packages/web build
node docs/evidence/opencode-hooks/result-integration/solo.mjs
node docs/evidence/opencode-hooks/scoped-consent/exercise.mjs
```

The [result exercise](live.mjs) uses the real adapter and Hindsight plugin against a local memory fixture. Only the fixture acknowledges the save. Set `RESULT_FIXTURE_ROOT` to a private directory outside the checkout with these inputs:

- `producer/`: an export of Hooks `379620e398d7e095849f39c5c9e0f45bb6cc0847` containing `plugins/hindsight-wrapper`, `hooks/question-gate/question_gate.py`, `hooks/agent-memory/install`, `hooks/agent-memory/tests/verify_openchamber_hook_outcomes.py` and `hooks/repo-guard`. Preserve their relative paths.
- `adapter.py`: staged via the producer's `prepare-openchamber-hook-outcomes.py` using `--adapter` for the read-only input and `--output` for this copy. The tested copy's SHA-256 was `a3120a48fa17cc4e120ef9b6ece0e488fa77a0755ab7692ec112410ed293f6af`. The older lifecycle adapter patch is incompatible with this v1 producer.
- `model-context.js`: a copy of the corresponding context plugin, SHA-256 `d42b3aefce4d4969498e11cfb37f9b629072f7119df6dbaa9838c201db0864ff`.
- `frames/`: an empty directory for cropped card captures.

Run `node docs/evidence/opencode-hooks/result-integration/live.mjs` from the checkout root. The server, project, session state and browser profile are disposable. Run the producer's Python verification separately from the staging directory with `python3 -IBS producer/hooks/agent-memory/tests/verify_openchamber_hook_outcomes.py --adapter adapter.py`.

## Verification

The original server failed 13 of the 193 selected checks before the result changes. Additional cases reproduced superseded callbacks, a lost veto warning in history, lost failure categories and unsafe public topics. The corrected build passed the checks below. Logs and screenshots stay outside Git in the local `20261229-hook-integration-7Kbpkh0i` archive. The first line of each package test log lists its selection.

| Check | Result | Evidence |
| --- | --- | --- |
| `bun run check:changed -- --base 2c8f3119fa2724878dadcc2e99002e2da88c91de` | Exit 0, 17 locales, no new findings | `logs/quality-final.log` |
| Web build | Exit 0, bundled server 2.6.7 | `logs/build-final.log` |
| `bun run --cwd packages/web test` with selected files | 634 passed in 11 files | `logs/server-final.log` |
| `bun run --cwd packages/ui test` with selected files | 13 files passed | `logs/ui-final.log` |
| Python adapter verification | 11 checks passed | `logs/producer.log` |
| Session read consent | 11 checks passed, including changed file, environment and repository | `logs/consent.log` |
| Stop timing | Warning without private reason, skip excluded, overlapping responses without extra requests | `logs/solo.log` |
| Result delivery | One identity through `checking` and `usage`, a new identity for the next prompt, previous result archived once, empty inbox | `logs/live.log` |
| Turkish web and hosted mobile | Reload, touch at 390 px, collapsed technical details, no raw memory in notices | `frames/live-stop.png`, `frames/saved-stop.png`, `frames/mobile-stop.png` |

The external bridge used test doubles. Native app execution, subagent sessions, newer producer revisions and changes to the installed hooks were outside this verification.

## Hook result review

2026-12-29 · Verification · Base `f338243b0b27608b83a2b68509a6aac8d5653c25`

The [headline tests](../../../../packages/ui/src/lib/opencode/hook-notice.test.ts) check each pair of six usage results in both orders. A failed save leads a failed search. Both precede missing information and a successful save. Expanded results keep their original order. The [React card](../../../../packages/ui/src/components/chat/message/SessionNoticeBlock.test.tsx) and [native timeline](../../../../packages/ui/src/components/chat/engine/native/rows/timelineNotice.parity.test.tsx) expose the visible headline and the current disclosure action in the accessible name.

Run the following from a built checkout with the local fixtures. The [lifecycle exercise](../lifecycle/exercise.mjs) checks the entire public warning outcome, the absence of the private reason and the empty inbox in both modes.

```sh
bun run --cwd packages/ui test hook-notice.test.ts SessionNoticeBlock.test.tsx timelineNotice.parity.test.tsx
node docs/evidence/opencode-hooks/lifecycle/exercise.mjs
node docs/evidence/opencode-hooks/lifecycle/exercise.mjs --join
node docs/evidence/opencode-hooks/result-integration/solo.mjs
```

Local archive `20261229-hook-review-mfWp5wnb`:

- `logs/ui-before.log`, `logs/lifecycle-before.log` and `logs/join-before.log` reproduce the original failures. After the fixes, the three UI files passed 103 tests. The wider selections passed all 13 UI files and 634 server tests in 11 files. See `logs/ui-final.log`, `logs/server.log`, `logs/lifecycle.log`, `logs/join.log` and `logs/solo.log`.
- `logs/build.log` records the web build with bundled OpenCode 2.6.7. Run the archived `hook-review.mjs` from the checkout root with a disposable home and Chrome. It injects synthetic v1 results through local hook commands. `logs/browser.log` records Chrome's computed button name and expanded state for six Turkish cards, including both result orders, touch at 390 px and keyboard collapse. `frames/` holds the captures. This run used no installed adapter, external producer, live memory service or packaged desktop app.
- `bun run check:changed -- --base 2c8f3119fa2724878dadcc2e99002e2da88c91de` and `bun run test` exited 0. The first six packages passed 2,497 test files. Web and bundled server tests passed 18,713 cases and skipped 211. See `logs/quality.log` and `logs/full-summary.log`.

## Review fixes and PR verification

2026-12-29 · `hook-results-pr` · Reviewed revision `024ccee5434fcdc4d971f4c87e4d5997784ddbe9`

The [server](../../../../packages/web/server/lib/hooks/result-notice.ts) and [transcript](../../../../packages/ui/src/lib/opencode/hook-notice.ts) drop topics with credential markers. A missing notice payload produces a fixed error. An observer that exits with code 2 reports a hook failure. The [Stop tests](../../../../packages/web/server/lib/hooks/plugin.test.js) cover a queued prompt awaiting admission during a failed execution and a pending lookup evicted from the history buffer by 64 other sessions. A newer step in the same session still invalidates the lookup.

Checking [all fixture requests](model-input.mjs) exposed a `SessionStart` diagnostic in a recap. The [title](../../../../packages/web/server/lib/opencode/session-title-plugin.test.js) and [recap](../../../../packages/web/server/lib/session-assist/context.test.js) tests check that ordinary attachments and real startup context survive while diagnostics stay out of the request. Both lifecycle runs above now wait for the local provider to receive a recap with startup context.

The local archive `20261229-hook-results-pr-4fnwC262` holds the logs and the 12 PR screenshots. `logs/review-ui-before.log`, `logs/review-web-before.log`, `logs/review-join.log` and `logs/assist-before.log` record the failing cases before the fixes. All final checks below exited 0.

| Check | Result | Evidence under `logs/` |
| --- | --- | --- |
| `bun run type-check`, `bun run lint`, `bun run build`, `bun run check:changed -- --base 2c8f3119fa2724878dadcc2e99002e2da88c91de` | No new findings, 116 warnings in unchanged UI files | `final-type.log`, `final-lint.log`, `final-build.log`, `final-quality.log` |
| `bun run test` in the [isolated Linux environment](../../spaces/manifest.md) | First six packages: 2,497 files passed. Web and bundled server: 18,717 tests passed, 211 skipped | `final-full-summary.log` |
| `bun run --cwd packages/web test` and `bun run --cwd packages/ui test` with the selections on the first line of each log | 808 server tests in 18 files and all 13 UI files passed | `final-server.log`, `review-ui.log` |
| Lifecycle in both modes, single-session timing and read consent | No hook diagnostics in the recorded requests, no extra Stop turn, all 11 consent checks passed | `final-normal.log`, `final-join.log`, `final-solo.log`, `final-consent.log` |
| `VIEW=after node <archive>/screens.mjs` from the built checkout, with a disposable home and Chrome | 16 accessibility checks passed at 1180 and 390 px. The comparison used the UI from `2c8f3119fa2724878dadcc2e99002e2da88c91de` with the same local results. | `before.log`, `final-visual.log`, `../frames/` |

This run used local fixture commands and fixed model responses. It did not run the installed adapter, a live memory service or a native app.
