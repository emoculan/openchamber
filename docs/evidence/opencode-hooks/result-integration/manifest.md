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
