# Child sessions and Stop warnings

2026-12-28 · `fix/hook-lifecycle` · base `dd84da01a0` on `feat/hook-management`

## Behavior

The [event contract](../../../../packages/web/server/lib/hooks/DOCUMENTATION.md) keeps `SessionStart` on every new session. The additional `SubagentStart` callback requires a distinct parent. Its text belongs to the first child request only. A `Stop` hook can warn but cannot keep a turn open. Waiting questions use `awaitAnswer`. No settings, approvals or retention policy change during an upgrade.

## Run the isolated check

From the checkout root on Linux with Bun, Node, Git and Bash:

```sh
bun run --cwd packages/web build
node docs/evidence/opencode-hooks/lifecycle/exercise.mjs
node docs/evidence/opencode-hooks/lifecycle/exercise.mjs --join
```

The [exercise](exercise.mjs) starts the bundled OpenCode server with a disposable home, project, hook definitions and loopback provider. The provider returns a fixed answer for one session and requests one native subagent in another. It inspects only synthetic input. The fixture removes its state on exit.

The solo session issued one model request. Its `Stop` warning appeared in session metadata with an empty inbox. The summary counted one hook, excluded the private reason and skipped command, and matched the original session. The `general` child received both context markers on its first request. After a tool call, only the ordinary session marker remained. The other marker was absent from stored messages and from the parent. A delayed Stop completed during a second turn; exactly two model requests ran.

With `--join`, the fixture also starts three nested sessions. The innermost child withholds `SubagentStart` until the middle session receives its report, then returns while the middle session is still generating. The root received the middle report and the innermost session's inbox remained empty. Flags only affect the disposable server.

For visual verification, add `--keep`, open the printed loopback URL and expand **Hook warning: Stop**. Send SIGTERM to the printed fixture PID when done. The fixture also closes after three minutes. The Turkish chat showed an amber **Kanca uyarısı: Stop** row immediately below the answer and the fixed diagnostic when expanded.

## Optional local adapter

[The patch](../../../../scripts/hooks/lifecycle-adapter.patch) targets the OpenChamber Python adapter with SHA-256 `af6a65b9c96bef43725324464cd27c11691e35ff07331ca29c2001fe1c01203c`. It is outside the application bundle. The application cannot infer whether a command that exits silently performed any work. The adapter reports intentional `Stop` skips explicitly and forwards a pending question's decision without its private reason. The existing child integration can use the new event after a separate definition change and approval. Register that command once to avoid duplicate graph lookups.

To verify a trusted matching source without changing the installation, use an empty private directory outside any repository as `scratch`. Set `source` to the adapter file. Run from the checkout root:

```sh
install -m 600 "$source" "$scratch/adapter.py"
git -C "$scratch" apply --check "$PWD/scripts/hooks/lifecycle-adapter.patch"
git -C "$scratch" apply "$PWD/scripts/hooks/lifecycle-adapter.patch"
python3 -I -S scripts/hooks/verify-lifecycle-adapter.py "$scratch/adapter.py"
```

The [adapter exercise](../../../../scripts/hooks/verify-lifecycle-adapter.py) passed memory and Hindsight skips, pending and empty questions, exit `2`, helper errors, valid and invalid parent ids and private-field checks. The child helper returned `additionalContext` immediately and left nothing for the next prompt to publish. The existing adapter suite also passed all 19 tests against the patched copy, including repeated Stop with transcript capture disabled. A copy of the installed question helper preserved the same pending card across two Stop events and returned no decision for another session.

## Independent review

Review identified a pending descendant inbox that could hold a joined report, a late notice that could start a model step, child text replay after a tool or fork, delayed adapter delivery and retained text after eviction. Ten plugin tests reproduced the failures before correction. The isolated adapter check also failed before the child response was moved to stdout. The corrected implementation records start notices at the first step and sends the live Stop summary through the session metadata writer. The detailed row can follow on the next real turn. Stale results release their buffered text.

## Regression checks

- From `packages/web`, `bunx vitest run server/lib/hooks server/lib/opencode/external-plugin-bridge.test.js server/lib/openchamber-control/render-page.test.js server/lib/openchamber-control/service.test.js` passed 460 tests across seven files. Coverage includes both plugin delivery paths, child-only matching and approval, races, byte limits, skipped commands, warnings and waiting forms.
- `bun run --cwd packages/ui test src/components/sections/hooks/HooksPage.test.tsx src/lib/i18n/messages/hooks-settings.i18n.test.ts src/lib/opencode/session-notices.test.ts src/components/chat/message/SessionNoticeBlock.test.tsx src/components/chat/engine/native/rows/timelineNotice.parity.test.tsx` passed all five files.
- `bun run check:changed -- --base dd84da01a0` passed, including key parity in 17 locales. Raw logs and screenshots stay outside Git in the local `20261228-lifecycle-checks` archive: `review-red.log`, `web-localized.log`, `ui-reviewed.log`, `quality-join.log`, `lifecycle-join.log`, `adapter-suite-reviewed.log`, `adapter-reviewed.log` and `question-live.log`.

## Combined checkout

An isolated checkout at `e9ad849b2c` included the PR #5 follow-up and the lifecycle changes. The server composition retained both the shell environment dependency and the serialized metadata update. This was a local integration exercise. Neither source branch was merged.

- The server command above plus `server/lib/environment/agent-shell.test.js server/lib/environment/runtime.test.js server/lib/notifications/trigger-runtime.test.js server/lib/opencode/shell-description-plugin.test.js` passed 619 tests in 11 files.
- The UI command above plus `src/components/chat/FormsInChat.test.tsx src/components/chat/FormFieldControl.test.tsx src/lib/i18n/messages/hook-consent.i18n.test.ts src/components/overview/OverviewAnswer.test.tsx src/components/chat/formSerializers.test.ts src/components/chat/FormCopyButtons.test.tsx` passed all 11 files.
- The web build, the same quality check, `git diff --check`, `node docs/evidence/opencode-hooks/scoped-consent/exercise.mjs` (11 cases) and the lifecycle exercise with `--join --keep` passed. The Turkish disclosure's accessible name matched the warning title. The loopback provider supplied no online model catalogue. The managed Linux web runtime was exercised live. The external bridge was checked with test doubles. No native application was run.
- Archive: `combined-build-final.log`, `combined-web-final.log`, `combined-ui-final.log`, `combined-quality-final.log`, `combined-consent-final.log`, `combined-join-inspect.log`, `combined-stop-closed.jpg`, `combined-stop-open.jpg`.

## PR #6 after PR #5 merged

On 2026-12-29, `fix/hook-lifecycle` at `709988deba` took in `feat/hook-management` at `40ba514655`. The server now creates the hooks once, after the environment is ready. The runner receives the shell variable names for read approvals and the callback receives the session metadata writer for Stop warnings.

- `bun run check:changed -- --base 40ba514655`, `git diff --check 40ba514655` and `bun run --cwd packages/web build` passed. The combined server selection above passed 619 tests with `bun run --cwd packages/web test`. The combined UI selection plus `src/sync/global-blocking-requests.test.ts` passed all 12 files.
- The [consent exercise](../scoped-consent/exercise.mjs) passed all 11 checks, including changes to the environment and the pending file. Both lifecycle runs passed with bundled OpenCode 2.6.7. A late Stop produced no extra model request and the nested report reached the root. The adapter check passed against a disposable copy.
- In Linux Chrome, the warning survived a web reload and expanded to show one hook. The same warning and the `SubagentStart` option appeared on hosted mobile. The installed adapter, hooks and approvals were unchanged.
- Local archive `20261229-pr6-4fyUyM6o`: `quality.log`, `server.log`, `ui-tests.log`, `web-build.log`, `consent.log`, `lifecycle.log`, `join.log`, `adapter.log`, `visual.mjs`, `visual.log` and the browser captures.
