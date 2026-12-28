# Session read consent

2026-12-28 · OpenChamber hook consent · Implementation, review and verification

## Scope and acceptance

The existing approval card shows the action, the agent's explanation when supplied, the verified target and any specific guard reason. The command and known working directory stay under **Technical details**. A different PR number or result filter in the same repository can use the same session grant. There are no persistent grants, new settings, adapter changes or release changes.

## What the tests check

- [The runner](../../../../packages/web/server/lib/hooks/runner.test.js) checks the actual inputs after the guards finish. A prefix such as `gh api graphql` can also introduce a mutation. [The classifier](../../../../packages/web/server/lib/hooks/read-scope.ts) accepts a single literal repository and PR query with a limited field set. A rewrite, multiple approval requests or a later denial prevents reuse.
- [The plugin](../../../../packages/web/server/lib/hooks/plugin.test.js) requires an explicit `session-read` answer. Changing the session, directory, actor, execution mode, policy, repository or operation requires another decision. Legacy `session` replies remain exact. An unclassified shell command has no session option.
- [The shared form](../../../../packages/ui/src/lib/i18n/messages/hook-consent.i18n.test.ts) keeps the original answer values through host snapshots. The [dock and transcript](../../../../packages/ui/src/components/chat/FormsInChat.test.tsx) and [overview](../../../../packages/ui/src/components/overview/OverviewAnswer.test.tsx) show the command as literal text in a closed disclosure.

## Independent review

The first review found six gaps. Sessions that can change location now lose the session option. Shell checks cover project overrides before asking and the actual directory and environment at launch. Searches stay exact because a source pattern can also match hidden or sensitive files. A compound command no longer takes its summary from its first operation. Copying a form includes the original command. Notifications use only the field title.

The live run also reproduced a change to `PATH` while the form was open. The approved command ran with the new search path before the fix. The shell now blocks that call. Concurrent calls with the same command keep separate checks until each completes.

A second review found three cases that failed before correction. A session with a movable working directory showed its initial location. A directory diff or history query could include sensitive files. Copying a GraphQL query added Markdown escapes. The form now omits unknown directories, Git diff and history grants require one existing source or documentation file, and both copy formats preserve the literal query.

## Reproduce the live run

From the checkout root on Linux with Chrome, Node, Git and Bash available:

```sh
bun run --cwd packages/web build
node docs/evidence/opencode-hooks/scoped-consent/exercise.mjs
```

[The exercise](exercise.mjs) starts an isolated web server with bundled OpenCode, a local model fixture, a temporary checkout and a fresh browser profile. A local `gh` fixture records the synthetic query and filter arguments. It makes no requests to GitHub. The exercise removes the fixture on exit. Set `CONSENT_FRAMES` to an existing empty directory to save the three dock frames.

1. Reload the pending approval. The same form remains and Enter opens and closes the command.
2. Approve Git status for the session. Two different status calls complete, both with pre and post hooks. A diff asks separately. Rejecting it produces no post hook.
3. Start a new session. Approving once prompts again on the next status query.
4. Inspect the Turkish PR card. The query is hidden until expanded. Reject the call.
5. Read four source files with one grant. Name and content searches each request an exact decision.
6. Change `GIT_WORK_TREE` or `PATH` while waiting. Each change stops the pending command and the next prompt offers only rejection and one-time approval.
7. In a new session, approve PR reads in `studio/tools`. The fixture receives PR 17 and PR 18 with different date filters. The card asks again for `studio/other`. Reject that request and check that only the first two queries reached the fixture.
8. Edit the requested file while its source approval is pending. Submit the session option. The first read fails and the second file has its own pending card.

For the visual comparison use [React Lab](../../../../tools/react-lab/README.md) with [the wide scene](scene.jsx) at 720 × 440 in dark mode and [the narrow scene](narrow.jsx) at 390 × 610 in light mode. The PR description carries the before and after frames and the dock recording. Raw logs and images stay out of Git.

## Validation

Linux x64, Bun 1.5.0, Node 24.22.3, bundled OpenCode 2.6.7. The comparison base is `feat/hook-management` at `dd84da01a0`.

- `bun run --cwd packages/web build` and `node docs/evidence/opencode-hooks/scoped-consent/exercise.mjs` passed. All 10 live checks passed.
- `bun run --cwd packages/web test server/lib/hooks server/lib/environment/runtime.test.js server/lib/notifications/trigger-runtime.test.js server/lib/opencode/external-plugin-bridge.test.js server/lib/opencode/shell-description-plugin.test.js` passed 271 tests in eight files.
- `bun run --cwd packages/ui test src/components/chat/FormsInChat.test.tsx src/components/chat/FormFieldControl.test.tsx src/lib/i18n/messages/hook-consent.i18n.test.ts src/components/overview/OverviewAnswer.test.tsx src/components/chat/formSerializers.test.ts src/components/chat/FormCopyButtons.test.tsx` passed all six files.
- `bun run check:changed -- --base origin/feat/hook-management` passed, including translation parity across 17 locales.
- The package tests used an isolated home, Git 2.56.1, an empty distribution npm configuration and IPv4 localhost resolution. The Electron updater test used the display. The SSH test needs a clean remote fixture without the host's system OpenCode executable. Both Electron files passed after isolating those prerequisites.
- `bun run test` passed all test files for root scripts (87), SDK (49), account core (8), UI (2,131), VS Code (92) and Electron (129). Two runs stopped in web with one intermittent failure each. The relay abort test timed out in one run. The Claude quota cache timestamp differed by 1 ms in the other. Neither module changed here.
- `bun run --cwd packages/web test server/lib/quota/providers/claude/index.test.js server/lib/relay/tunnel-abort.test.js opencode-server` passed all 31 selected tests and 61 bundled server tests, with one skipped.
- `bun run --cwd packages/web test` then passed the entire web package, including both cases: 18,596 passed, 210 skipped. Bundled server: 61 passed, one skipped.

Rollback: revert the change and reload the plugin. Grants live only in the plugin instance and there is no stored data migration.

## PR #5 follow-up on `e9ad849b2c`

The follow-up covers three findings: a checkout could resolve to a different Git root, a pending read could change targets, and a file path could include descendants of a former directory. The runner and both plugin builds now verify local targets. Ambiguous Git commands keep the one-time option. There are no new settings or persistent grants.

Linux verification on 2026-12-28:

- `bun run --cwd packages/web test server/lib/hooks server/lib/opencode/external-plugin-bridge.test.js server/lib/environment/agent-shell.test.js server/lib/environment/runtime.test.js server/lib/notifications/trigger-runtime.test.js` passed 299 tests in eight files. The linked checkout exercise also passed under Bun.
- `bun run --cwd packages/ui test src/sync/global-blocking-requests.test.ts src/components/overview/OverviewAnswer.test.tsx src/lib/i18n/messages/hook-consent.i18n.test.ts src/components/chat/FormFieldControl.test.tsx src/components/chat/FormsInChat.test.tsx` passed five files.
- The build and exercise above passed all 11 checks, including changing a real source file with the card open. `bun run check:changed -- --base dd84da01a0` and `git diff --check dd84da01a0` passed.
- Local archive `20261228-pr5-read-checks`: `git-red.log`, `pending-red.log`, `targets-red.log`, `hooks-green.log`, `forms-green.log`, `bun-linked-green.log`, `quality-final.log`, `web-build.log`, `scoped-file-live.log`.

The follow-up independent review ended without a report. The earlier reviews above cover the original branch. The new run did not exercise Windows or rerun the full workspace suite.
