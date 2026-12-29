# OpenCode Hooks — Development and PR Handoff / Geliştirme ve PR Dosyası

> Branch / Dal: `feat/hook-management`
>
> Worktree: `/tmp/openchamber-opencode-hooks`
>
> Base: `e4c510179` (`main`)
>
> Status / Durum: implementation, independent review fixes, runtime matrix, final checks and visual evidence complete; committed on `feat/hook-management`; feature request [#9613](https://github.com/openchamber/openchamber/issues/9613) opened (acceptance pending); push/PR authorization pending. / Uygulama, bağımsız inceleme düzeltmeleri, runtime matrisi, son kontroller ve görsel kanıtlar tamam; `feat/hook-management` dalında commit edildi; feature request [#9613](https://github.com/openchamber/openchamber/issues/9613) açıldı (kabul bekliyor); push/PR yetkisi bekliyor.

This document is the bilingual working record for the OpenCode Hooks feature. The English section is the reviewer-facing handoff; the Turkish section mirrors it for the maintainer. The module-level contract lives in [`packages/web/server/lib/hooks/DOCUMENTATION.md`](../packages/web/server/lib/hooks/DOCUMENTATION.md).

Bu belge OpenCode Hooks özelliği için çift dilli çalışma kaydıdır. İngilizce bölüm inceleyiciye yönelik teslim notudur; Türkçe bölüm aynı içeriği geliştirici için tekrarlar. Modül sözleşmesi [`packages/web/server/lib/hooks/DOCUMENTATION.md`](../packages/web/server/lib/hooks/DOCUMENTATION.md) dosyasındadır.

---

## English

### 1. What and why

OpenChamber had no first-class way to define user hooks or approve hook commands before they run. This branch adds an OpenChamber-native hooks system:

- Settings → OpenCode → **Hooks**, next to Plugins, manages global and project hook definitions.
- Hooks are grouped by package/custom category instead of rendering one card per hook. The list shows approval and enabled state, supports creating, editing, toggling, approving and deleting hooks, and switches between global and project scope.
- Hook commands never run unless the hook is **enabled** and its current **fingerprint** is approved for that scope.
- The server owns definitions, approvals and execution. OpenCode only forwards events through a managed or external plugin bridge, so edits and approvals apply on the next callback without rewriting plugins or restarting OpenCode.
- v1 exposes 12 events: `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `PreCompact`, `SessionStart`, `SubagentStart`, `Interrupt`, `SessionEnd`, `Stop`, `ModelRequest`, `ModelResolve`. Experimental or loose OpenCode mappings are visibly labeled.

The feature was built OpenChamber-native rather than as a Codex-compatible copy. The stdin/exit contract is intentionally Codex-like, but approvals, storage, runner ownership and plugin delivery belong to OpenChamber.

### 2. Architecture and data flow

1. **Settings UI** (`HooksPage.tsx`, `useHooksSettings.ts`, `lib/hooks.ts`) loads and saves scopes through `GET/PUT /api/hooks`. Writes send `{ hooks, approveIds }`; only ids named in `approveIds` receive a new approval record.
2. **Runtime** (`runtime.ts`) reads global hooks from `<dataDir>/hooks.json`, project hooks from `.openchamber/project.json` under `hooks`, and approvals from `<dataDir>/hook-approvals.json`. Project approvals live outside the repository, keyed by canonical project directory.
3. **Resolution** includes only hooks that are enabled and whose approval record matches the current fingerprint. Changing any executable field — including `enabled` — invalidates the old approval. A malformed or unreadable approvals file is never treated as approval.
4. **Runner** (`runner.ts`) executes matching hooks sequentially: global hooks, then the owning project's hooks. The project root is the working directory. Each command receives one JSON object on stdin plus `OPENCHAMBER_HOOK_EVENT`, `OPENCHAMBER_HOOK_ID` and `OPENCHAMBER_HOOK_NAME`; observe-only events also receive `input_incomplete: true` when the callback input was truncated or unserializable. Timeouts kill the process tree; output is capped at 64 KiB across stdout and stderr; the overall run budget is 840,000 ms. Blocking-hook failures — non-zero exit, spawn error, timeout, output overflow, non-empty stdout that is not a JSON object (including logs mixed with decision JSON) or budget exhaustion — stop later hooks and return a block (or `deny` for `PermissionRequest`). Empty or whitespace-only stdout on exit `0` is valid and produces no decision; observe-only events record invalid stdout as an error without blocking.
5. **OpenCode plugin** (`plugin.ts`) is materialized for managed OpenCode and embedded in the external local plugin bridge. It registers OpenCode hooks, reads definitions on every callback, applies decisions for actionable events, and fires observe-only events without delaying OpenCode. Inactive instances and callbacks without a connection return before reading or bounding payloads, and inactive/no-callback instances do not consume shared lifecycle dedupe records. A bounded single-pass size check keeps any callback field whose JSON already fits intact — even with uneven field sizes, deep nesting or more than 1,000 array items — without repeated serialization; only oversized fields run the budget-aware truncating traversal that keeps their JSON shape (long strings and collections are truncated in place, so hooks still see `tool_input.command` as a string). Any truncation or unserializable value sets the top-level `inputIncomplete` flag on both blocking and observe-only callbacks, and observe-only hooks receive it on stdin as `input_incomplete: true`. The runner blocks/denies matching blocking hooks from that flag without running them, while unmatched events proceed unchanged; the plugin also ignores decisions derived from incomplete blocking input. `UserPromptSubmit` `additionalContext` is queued per session and message id and injected by the `context` hook as text parts on the existing user message only when that message id is the last delivered user message in stored session context, never as a second consecutive user message and never by changing the persistent prompt; later model steps and retries keep receiving it, older delivered entries are discarded, cancelled and deleted turns discard it and reject late callbacks, and interrupted or failed executions keep queued prompt entries. `PreToolUse` `additionalContext` is appended to the completed tool result in `execute.after`; `SessionStart` `additionalContext` is queued per session in a shared map, its pending promise is registered immediately, the first model step waits at most 1,000 ms for it, and late responses are discarded instead of moving to a later step. The first step marks the session as stepped even when no SessionStart request is pending, so a late `session.created` is observed but its context is discarded instead of reaching the next turn; existing sessions without a pending SessionStart never wait on later prompts. Shared context is capped at 512 KiB total with oldest-first eviction and cleaned on delete/interrupt and late responses across plugin instances, and the shared session-epoch map applies its 2,000-entry cap on every bump; `Stop` remains observe-only with no fake blocking.
6. **Callback route** `POST /api/openchamber/hooks/event` requires the same-machine agent-tool authorization and a Bearer token before parsing JSON, and requires a non-empty absolute `directory` with no server-cwd fallback. Its body accepts `{ event, directory, sessionID?, data?, inputIncomplete? }`; `inputIncomplete` blocks/denies only when a matching blocking hook exists and is forwarded to observe-only hook stdin as `input_incomplete: true`. Blocking events (`UserPromptSubmit`, `PreToolUse`, `PermissionRequest`) fail closed when a configured callback fails or times out; an inactive bridge stays a no-op.

Only blocking events can reject an action. `PostToolUse` cannot modify a tool result, and model events expose only non-secret routing fields.

### 3. Persisted and external contracts

| Contract | Location / shape | Notes |
| --- | --- | --- |
| Global hook definitions | `<dataDir>/hooks.json` | Unknown top-level fields survive rewrites. |
| Project hook definitions | `.openchamber/project.json` → `hooks` | Written through the project config runtime; approvals are not stored in the repository. |
| Approvals | `<dataDir>/hook-approvals.json` | Global under `global`; project under `projects[<canonical project directory>]`. |
| Hooks API | `GET/PUT /api/hooks` | Read routes report invalid/unreadable state; writes fail with `409` without changing files. |
| Hook callback | `POST /api/openchamber/hooks/event` | Authorized; 2 MiB body limit; validates `{ event, directory, sessionID?, data?, inputIncomplete? }` with a non-empty absolute `directory`; no server cwd fallback. |
| Plugin materialization | `<instance>/hooks/openchamber-hooks` | Managed plugin is regenerated per instance; external bridge setup is dormant when `OPENCHAMBER_AGENT_TOOL_URL` is set. |

Validation limits: up to 100 hooks per scope, unique ids matching `^[A-Za-z0-9._-]{1,80}$`, names 1–120 trimmed characters, commands 1–20,000 trimmed characters, matchers up to 500 characters and valid JavaScript regexes, timeouts 1,000–300,000 ms (default 60,000), events restricted to the catalogue.

### 4. UI and runtime surfaces

- **Shared UI:** Settings page under OpenCode next to Plugins; package/custom grouping; dialogs for create/edit/delete; target-scoped state reset when switching global/project scope; search entries; page title/metadata; 17 locale catalogs with parity test.
- **Web / Desktop Electron:** shared Settings UI; server routes, runner, managed plugin and external bridge run in the web server used by both.
- **VS Code:** the Hooks page is hidden in VS Code; shared server contracts remain available.
- **Mobile:** `hooks` is registered in the mobile settings navigation so the page is reachable in the shared mobile UI.
- **Relay:** no relay code or transport changes.

### 5. Decisions worth remembering

- Fingerprint approval instead of id-only approval: external edits cannot silently run a changed command.
- Approvals stored outside the repository: checked-in project files cannot self-approve commands.
- Server-owned execution: one enforcement point for UI and plugin; no plugin rewrite needed for edits.
- Blocking prompt rejection uses a thrown error from OpenCode's prompt hook because the pinned OpenCode release has no typed rejection API. This is labeled experimental.
- Blocking callback failures fail closed; observe-only callbacks are fire-and-forget.
- Model request headers are not forwarded because they can contain credentials.
- The UI groups hooks by the package suffix in `Name (Event)` when the suffix is a valid event name; otherwise it falls back to the translated Custom/Özel group.
- Definitions are written before approvals so a failed definition write leaves approvals untouched; a failed approval write leaves the new definitions unapproved (fail closed).
- Linked worktrees (including nested ones) run hooks in the worktree checkout, while registered subprojects, submodules and separate-git-dir layouts keep the owning project root.
- The timeout editor accepts fractional seconds up to millisecond precision so externally stored `timeoutMs` values survive an edit round trip.
- A message-only `PermissionRequest` output updates the message without replacing the current effect, or returns a message-only result when the caller supplied no `allow`/`ask` effect.
- `PreToolUse` with `permissionDecision: "ask"` waits for all guards, then asks for a decision without a time limit. The card shows the action and the agent's explanation when available. Expand **Technical details** to check the command and, when known, the working directory. Choose **Reject** or **Approve once**. A denial, failure, interruption or dismissal blocks the call. Chat messages never grant approval. `hookSpecificOutput.lockInput: true` blocks input replacement from that hook onward.
- When available, **Allow for this session** describes what can repeat. For example, reading another PR in the same repository can use the same grant. Workflow status, Git status, diffs and history each need their own decision. Source and documentation reads stay within the displayed directory. A Git diff or history check qualifies only when it names a single such file. Searches and other tools can ask to repeat the exact action. Shell commands outside the verified read set need approval each time. If the session can switch machines or the shell environment can redirect the command, expect a fresh prompt. Every call still runs the guards. A grant stays in memory for this session, directory, agent and policy.
- Blocking-hook command failures fail closed in the runner as well as in the plugin; observe-only failures are recorded without blocking. Output overflow (`outputTruncated`) and non-empty stdout that is not a JSON object (invalid JSON, logs plus decision JSON, arrays or scalars) are errors on blocking events, while empty or whitespace-only stdout on exit `0` is a valid no-decision result.
- Truncated callback fields preserve structure and types instead of replacing the whole field with a `{ truncated, preview }` marker, and set a top-level `inputIncomplete` flag for blocking and observe-only events; observe-only hook stdin carries `input_incomplete: true`. Values whose JSON fits are preserved completely even when unevenly sized, deeply nested or over 1,000 array items, using one bounded size pass before any truncation. Matching blocking hooks are blocked/denied without running; unmatched events are not broken.
- `PreToolUse` context travels with the tool result. `SessionStart` runs for every new session. Children also trigger `SubagentStart`, which matches the child agent and requires a distinct parent id. Both callbacks run concurrently. The first model step waits up to 1,000 ms total. The two responses share 64 KiB, with `SessionStart` first. Its context stays in history. Only the first child request receives `SubagentStart` context. It stays out of history and forks. Start notices appear at the first step. Late responses are discarded.
- Shared pending context is capped at 512 KiB total with oldest-first eviction and cleaned on delete/interrupt and late responses across plugin instances; inactive/no-callback instances do not consume lifecycle dedupe records. The shared session-epoch map enforces its 2,000-entry cap on every bump instead of waiting for the next prune.
- Use `awaitAnswer: true` for a question that must wait for a reply. `Stop` runs at idle. Exit `2`, `block`, `deny` or `continue: false` raises a warning without starting another model step. A `Stop` command can return `hookSpecificOutput.skipped: true` on exit `0` to report that it had no work. Skips do not count as successes.
- Expand the card below the latest answer to see [reported results](../packages/web/server/lib/hooks/DOCUMENTATION.md#timeline-results) in the interface language. Technical details start closed. The next turn can add the previous result to history. Exit `0` alone cannot confirm a memory search, save or pending question. The [optional adapter patch](../scripts/hooks/lifecycle-adapter.patch) targets the older adapter and does not apply to the v1 result producer.

Full rationale and event mapping table: [`packages/web/server/lib/hooks/DOCUMENTATION.md`](../packages/web/server/lib/hooks/DOCUMENTATION.md).

### 6. Verification performed so far

| Check | Result |
| --- | --- |
| `NODE_OPTIONS=--max-old-space-size=6144 PATH="/tmp/opencode/bun/node_modules/.bin:$PATH" bun run check:changed` | Passed: type-check, lint, dead code, ratchet and file size. Log: `/tmp/opencode/check-changed-final-full.log`. |
| `bun run build` | Passed: UI/web/VSCode/Electron build completed (`Done in 49.86s`). Log: `/tmp/opencode/build-final.log`. |
| Focused server tests (`bun x vitest run` in `packages/web` on hook tests and OpenCode bridge/config tests) | 6 files, 110 tests passed. |
| Focused UI tests (`bun test` on `HooksPage.test.tsx` and `hooks-settings.i18n.test.ts`) | 2 files, 9 tests passed, 2,478 `expect()` calls. |
| Full tests (`LC_ALL=C LANG=C bun run test`) | scripts 72/72, sdk 47/47, ui 2,052/2,052, vscode 92/92; electron 128/129 files and web 951/970 files passed. Remaining failures are unrelated environment/parallel-timeout tests: electron `ssh-manager.test.mjs` expects no system `opencode` CLI but `/usr/bin/opencode` exists; web failures are in cli stop, register-server-sources timeout, npm permissions, dev-server page-probe timeouts, git worktree archive, and shared contracts/settings ECONNREFUSED. Default `tr_TR.UTF-8` locale additionally fails `scripts/verify/stand.test.mjs` because Git emits a Turkish error message; it passes under `LC_ALL=C`. Logs: `/tmp/opencode/full-test-final-c.log`, `/tmp/opencode/web-test-final.log`. |
| Earlier live callback checks before worktree restart | `UserPromptSubmit` → 200 `{"ran":3}`; `PreToolUse` → 200 `{"ran":2}`. |
| Live hooks test against configured 15 hooks (2026-12-26) | `repo-guard` blocked `rm -rf` and `.env` reads; safe `shell` ran 2 hooks; `UserPromptSubmit` ran 3; `SessionStart` ran 4; `Stop` ran 3; `SessionEnd`, `PreCompact`, `Interrupt` ran 1 each; `PostToolUse` ran 0 (no configured hooks). Hooks repo tests: repo-guard 5/5, learning-bridge 3/3, Python compile passed. A live OpenCode session create/delete marker test exposed duplicate lifecycle callbacks across per-location plugin instances (22 callbacks for one event before fix); after the event-id dedupe fix, one create/delete produced exactly 1 `SessionStart` and 1 `SessionEnd` callback. Test hooks were removed and the preview restored to 15 approved/enabled hooks. |
| Isolated dev preview | `/health` ready on API `3901` with managed OpenCode on an allocated loopback port; `/api/hooks` returned 15 global hooks, all approved and enabled (restored after evidence capture). |
| Plugin load check | Managed OpenCode loaded `cbm-augment.ts`, `superpowers-loader`, `hindsight-wrapper` and `openchamber-hooks`; old global plugins were not loaded in that isolated run. |
| Isolation check | Existing service PID `93870` remained untouched; the isolated preview used `/tmp/opencode/openchamber-electron-preview` and `/tmp/opencode/openchamber-electron-preview-ud`. |
| Fork `fork/release` focused tests and local AppImage (2026-12-26) | Hook server tests: 5 files, 89 tests passed; hook UI/i18n tests: 2 files, 9 tests passed; Electron architecture tests: 57 passed; updater tests: 61 passed, 1 skipped. Local Linux x64 AppImage build `2.12.0` completed and passed packaged OpenCode server, AppImage and `latest-linux.yml` verification. Logs: [`docs/evidence/opencode-hooks/MANIFEST.md`](evidence/opencode-hooks/MANIFEST.md). |

#### 6a. Runtime matrix

| Runtime | What ran and saw |
| --- | --- |
| Web | Headless Chrome against isolated preview `http://127.0.0.1:5173` on Linux: opened Settings > Hooks; 5 package groups and 15 hooks shown; Add hook dialog opened and empty submit showed `Name is required.`; project scope disabled without a project. |
| Desktop (Electron) | Isolated `electron:dev` window driven over CDP port `9333` with real mouse input: opened Settings > Hooks; 5 package groups and 15 hooks shown; Add hook dialog opened and closed. |
| VS Code | No `packages/vscode` source changed. Settings metadata check returned `visibleWeb: true`, `visibleVSCode: false` for `hooks`, keeping the page hidden in VS Code. |
| Hosted mobile | Headless Chrome at 390×844 on `/mobile.html`: opened Settings > Hooks; 5 groups and 15 hooks shown; no horizontal overflow. |
| Capacitor mobile | Same shared mobile UI code as hosted mobile; not separately run in the Capacitor shell / iOS Simulator. |
| Relay | Does not run here; no relay code or transport changed. |

#### 6b. Independent review

Two independent `review-changes` passes found no blocker-level defects. The first pass raised seven minor issues (timeout millisecond round trip, nested linked worktree cwd, approval/definition write order, controls enabled during save, stale project scope state, callback directory fallback, and message-only permission output); all were fixed with regression tests in `fix(hooks): harden runtime edge cases` and `fix(ui): handle hook settings edge cases`. The verification pass confirmed all seven and raised two follow-up minor issues (submodule/separate-git-dir and registered-subproject cwd preservation, plus the bilingual doc still showing optional `directory`); both are fixed with tests and this doc update.

#### 6c. Visual evidence (committed archive)

Captured from the isolated preview at the current feature HEAD in English at 1440×1100 (wide) and 390×844 (narrow), light and dark themes. The unapproved-hook states used a temporary `lint-check (PostToolUse)` definition and captured the approval warning, the row warning pill and the approval dialog; original hooks and approvals were restored afterward. There is no meaningful before screenshot because Settings > Hooks is a new page. The files are archived under [`docs/evidence/opencode-hooks/`](evidence/opencode-hooks/MANIFEST.md) with a manifest, at the maintainer's explicit request for this fork branch.

- [`wide-light-hooks.png`](evidence/opencode-hooks/wide-light-hooks.png)
- [`wide-dark-hooks.png`](evidence/opencode-hooks/wide-dark-hooks.png)
- [`wide-light-add-dialog.png`](evidence/opencode-hooks/wide-light-add-dialog.png)
- [`wide-dark-approval-warning.png`](evidence/opencode-hooks/wide-dark-approval-warning.png)
- [`wide-dark-approval-row.png`](evidence/opencode-hooks/wide-dark-approval-row.png)
- [`wide-dark-approval-dialog.png`](evidence/opencode-hooks/wide-dark-approval-dialog.png)
- [`narrow-light-hooks.png`](evidence/opencode-hooks/narrow-light-hooks.png)
- [`narrow-light-hooks-list.png`](evidence/opencode-hooks/narrow-light-hooks-list.png)
- [`narrow-dark-hooks.png`](evidence/opencode-hooks/narrow-dark-hooks.png)
- [`narrow-dark-hooks-list.png`](evidence/opencode-hooks/narrow-dark-hooks-list.png)
- [`narrow-dark-add-dialog.png`](evidence/opencode-hooks/narrow-dark-add-dialog.png)

Hook notice timeline visibility (merged from `feat/hook-management` at `e2ec69616e`) was additionally verified in the isolated Linux x64 AppImage 2.12.1 build on 2026-12-27: failed `SessionStart`/`UserPromptSubmit` hooks render as bold red expandable rows, while a successful `SessionStart` hook renders as a grey summary row. Screenshots, computed styles and verification logs are in the manifest under "Hook notice timeline verification": [`hook-notice-fail-live.png`](evidence/opencode-hooks/hook-notice-fail-live.png), [`hook-notice-fail-expanded-live.png`](evidence/opencode-hooks/hook-notice-fail-expanded-live.png), [`hook-notice-ok-live.png`](evidence/opencode-hooks/hook-notice-ok-live.png), and [`live-hook-notices-verify.md`](evidence/opencode-hooks/live-hook-notices-verify.md).

Upstream `CONTRIBUTING.md` normally expects evidence in the PR description and flags committed evidence on the branch (`evidence-in-branch`). Before opening the upstream PR, decide whether to keep this branch archive and link/upload the files from the PR description, or move them out of the branch if following the upstream intake rule strictly.

Isolated preview settings: data `/tmp/opencode/openchamber-electron-preview`, user data `/tmp/opencode/openchamber-electron-preview-ud`, host `127.0.0.1`, UI `5173`, API `3901`, isolated `OPENCODE_CONFIG_DIR=/tmp/opencode/openchamber-electron-preview/opencode-config`.

### 7. Remaining work before opening a PR

1. Feature request [#9613](https://github.com/openchamber/openchamber/issues/9613) is opened; wait for maintainer acceptance or approval of the scope per [`CONTRIBUTING.md`](../CONTRIBUTING.md), then link `Fixes #9613` (or the decided issue) in the PR.
2. Decide how to present visual evidence for upstream PR intake: the files are committed in `docs/evidence/opencode-hooks/` on this fork branch per request, while upstream normally expects evidence in the PR description and flags `evidence-in-branch`.
3. If the Capacitor shell is claimed separately, run it in the Capacitor shell / iOS Simulator; currently the shared mobile UI is verified through hosted mobile `/mobile.html`.
4. Inspect recent merged PRs (checked examples: #9524, #9526) and follow [`PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md) exactly: What and why, Affected surfaces/runtime matrix, Validation, Live run, Visual evidence, Known problems.
5. Push `feat/hook-management` to the fork and open the cross-repo PR against `openchamber/openchamber` base `main` only with authorization.
6. Keep any further fixes on `feat/hook-management` (never on `main`) and re-run the required checks on the final HEAD.

### 7a. Commit packages

The branch is split into reviewable commits:

1. `feat(hooks): add hook definitions and approval runtime` — event catalogue, validation, fingerprints, definition storage and approvals.
2. `feat(hooks): add hook runner, callback API and plugin source` — command runner, authorized callback route, plugin materialization source, server wiring and module documentation.
3. `feat(opencode): deliver approved hooks through plugins` — managed and external OpenCode plugin integration and tests.
4. `feat(i18n): add hooks settings translations` — 17 locale catalogs and key/placeholder parity test.
5. `feat(ui): add Hooks settings page with package grouping` — Settings UI, API client, target-scoped state, navigation/search/metadata wiring and UI tests.
6. `docs(hooks): add bilingual development and PR handoff` — this bilingual development/PR record.
7. `fix(hooks): harden runtime edge cases` — server review fixes: worktree cwd, write ordering, callback directory, permission message-only behavior, tests and module docs.
8. `fix(ui): handle hook settings edge cases` — timeout precision and validation strings, busy-save controls, project scope reset, tests.
9. `docs(hooks): record review, runtime matrix and visual evidence` — bilingual handoff update.
10. `docs(hooks): archive visual evidence and link feature request #9613` — committed screenshots, manifest and issue link for this fork branch.
11. `fix(hooks): dedupe lifecycle events across plugin locations` — dedupe global lifecycle event callbacks across OpenCode's per-location plugin instances, with regression test and module doc update.

### 8. File map

- `packages/web/server/lib/hooks/` — events, runtime, runner, plugin, routes, tests and module `DOCUMENTATION.md`.
- `packages/web/server/lib/opencode/managed-config-file.ts` — materializes the managed hooks plugin.
- `packages/web/server/lib/opencode/external-plugin-bridge.ts` — embeds hooks setup in the external plugin bridge.
- `packages/web/server/lib/server-frame/common-request-middleware.ts` — `/api/hooks` body parsing.
- `packages/web/server/lib/server-frame/feature-routes-runtime.ts`, `packages/web/server/runtime.ts` — runtime and route wiring.
- `packages/ui/src/components/sections/hooks/` — `HooksPage.tsx`, tests and exports.
- `packages/ui/src/hooks/useHooksSettings.ts`, `useTargetScopedState.ts` — target-keyed loading and state reset.
- `packages/ui/src/lib/hooks.ts`, `packages/ui/src/lib/settings/search-hooks.ts` — API client and settings search.
- `packages/ui/src/lib/i18n/messages/hooks-settings.i18n.ts` and 17 locale catalogs — UI strings and parity test.
- `packages/ui/src/components/views/SettingsView.tsx`, `packages/ui/src/lib/settings/metadata.ts`, `pageTitle.ts`, `search.ts`, `packages/ui/src/apps/mobileSettingsNavigation.ts` — navigation, metadata, title and search wiring.
- `packages/ui/src/components/sections/DOCUMENTATION.md` — UI module documentation.
- `packages/web/server/lib/opencode/DOCUMENTATION.md` — managed/external plugin contract update.

### 9. Known open items

- Feature request [#9613](https://github.com/openchamber/openchamber/issues/9613) is open; maintainer acceptance / approved scope is pending before linking `Fixes #9613` in a PR.
- Visual evidence is archived in `docs/evidence/opencode-hooks/` on this fork branch by request; upstream PR intake normally expects evidence in the PR description and flags committed evidence on the branch.
- OpenChamber GitHub integration token can create issues as `emoculan`; `gh` CLI auth remains invalid, so CLI-based gist upload/PR creation is unavailable unless re-authenticated or done via API/UI.
- Capacitor mobile / iOS Simulator shell was not separately run; shared mobile UI was verified via hosted mobile `/mobile.html`.
- No blocking review or implemented-feature problems remain; the full-suite failures above are unrelated environment/test assumptions.
- `UserPromptSubmit` `additionalContext` is delivered as a text part on the existing user message matched by session and stored message id, so it never creates adjacent user roles, never changes the persistent user prompt, is re-applied on later model steps and retries, and cannot attach to a cancelled, blocked or different-session turn; interrupted or failed executions keep queued prompt entries.
- `experimental.idle` cannot veto completion. `SessionStart` and `SubagentStart` context requires a creation event after subscription and a first `experimental.step`.
- Changes are committed on `feat/hook-management`; `main` is untouched at `e4c510179`. Push/PR not performed.

---

## Türkçe

### 1. Ne ve neden

OpenChamber'da kullanıcıların kanca (hook) tanımlaması ve kanca komutlarının çalışmadan önce onaylanması için birinci sınıf bir yol yoktu. Bu dal OpenChamber'a özgü bir kanca sistemi ekler:

- Ayarlar → OpenCode → **Kancalar** sayfası, Eklentiler'in yanında global ve proje kanca tanımlarını yönetir.
- Kancalar tek tek kartlar yerine paket/özel kategoriye göre gruplanır. Liste onay ve etkin durumunu gösterir; kanca oluşturma, düzenleme, açma/kapama, onaylama ve silmeyi destekler ve global/proje kapsamı arasında geçiş yapar.
- Bir kanca komutu yalnızca kanca **etkinse** ve güncel **parmak izi** o kapsam için onaylıysa çalışır.
- Tanımlar, onaylar ve çalıştırma sunucunun sahipliğindedir. OpenCode yalnızca yönetilen veya harici eklenti köprüsü üzerinden olayları iletir; böylece düzenlemeler ve onaylar eklentiyi yeniden yazmadan veya OpenCode'u yeniden başlatmadan bir sonraki geri çağırmada uygulanır.
- v1 12 olay sunar: `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `PreCompact`, `SessionStart`, `SubagentStart`, `Interrupt`, `SessionEnd`, `Stop`, `ModelRequest`, `ModelResolve`. Deneysel veya gevşek OpenCode eşlemeleri görünür biçimde etiketlenir.

Özellik Codex uyumlu bir kopya olarak değil, OpenChamber'a özgü olarak geliştirildi. stdin/exit sözleşmesi bilinçli olarak Codex benzeridir; ancak onaylar, depolama, çalıştırıcı sahipliği ve eklenti teslimi OpenChamber'a aittir.

### 2. Mimari ve veri akışı

1. **Ayarlar arayüzü** (`HooksPage.tsx`, `useHooksSettings.ts`, `lib/hooks.ts`) kapsamları `GET/PUT /api/hooks` üzerinden yükler ve kaydeder. Yazma istekleri `{ hooks, approveIds }` gönderir; yalnızca `approveIds` içinde adı geçen kimlikler yeni onay kaydı alır.
2. **Çalışma zamanı** (`runtime.ts`) global kancaları `<dataDir>/hooks.json`, proje kancalarını `.openchamber/project.json` içindeki `hooks` anahtarından ve onayları `<dataDir>/hook-approvals.json` dosyasından okur. Proje onayları depo dışında, kanonik proje dizini anahtarıyla tutulur.
3. **Çözümleme** yalnızca etkin olan ve onay kaydı güncel parmak iziyle eşleşen kancaları dahil eder. Çalıştırılabilir herhangi bir alanın değişmesi — `enabled` dahil — eski onayı geçersiz kılar. Bozuk veya okunamayan onay dosyası asla onay sayılmaz.
4. **Çalıştırıcı** (`runner.ts`) eşleşen kancaları sırayla çalıştırır: önce global kancalar, sonra sahibi olan projenin kancaları. Çalışma dizini proje köküdür. Her komut stdin'de tek bir JSON nesnesi ve `OPENCHAMBER_HOOK_EVENT`, `OPENCHAMBER_HOOK_ID`, `OPENCHAMBER_HOOK_NAME` ortam değişkenlerini alır; gözlem olayları geri çağrı girdisi kısaltıldıysa veya serileştirilemediyse `input_incomplete: true` da alır. Zaman aşımları süreç ağacını sonlandırır; çıktı stdout ve stderr toplamında 64 KiB ile sınırlanır; toplam çalışma bütçesi 840.000 ms'dir. Engelleyici kanca hataları — sıfır dışı çıkış, spawn hatası, zaman aşımı, çıktı taşması, JSON nesnesi olmayan boş olmayan stdout (karar JSON'u ile karışmış günlük satırları dahil) veya bütçe tükenmesi — sonraki kancaları durdurur ve blok (veya `PermissionRequest` için `deny`) döndürür. Çıkış `0` ile boş veya yalnızca boşluk içeren stdout geçerlidir ve karar üretmez; gözlem olayları geçersiz stdout'u bloklamadan hata olarak kaydeder.
5. **OpenCode eklentisi** (`plugin.ts`) yönetilen OpenCode için üretilir ve harici yerel eklenti köprüsüne gömülür. OpenCode kancalarını kaydeder, her geri çağırmada tanımları okur, işlem gerektiren olaylarda kararları uygular ve yalnızca gözlem olaylarını OpenCode'u geciktirmeden ateşler. Etkin olmayan örnekler ve bağlantısı olmayan geri çağırmalar yükü okumadan veya sınırlamadan döner; etkin olmayan/geri çağırmasız örnekler paylaşılan yaşam döngüsü tekilleştirme kayıtlarını tüketmez. Tek ve sınırlı boyut kontrolü, JSON'u zaten sığan geri çağrı alanını — alan boyutları dengesiz olsa, derin iç içe geçse veya 1.000'den fazla dizi öğesi içerse bile — tekrarlı serileştirme olmadan tam korur; yalnızca sınırı aşan alanlar JSON biçimini koruyan bütçe farkındalıklı kısaltma geçişinden geçer (uzun metinler ve koleksiyonlar yerinde kısaltılır; kancalar `tool_input.command` alanını hâlâ metin olarak görür). Her kısaltma veya serileştirilemeyen değer hem engelleyici hem gözlem geri çağrılarında üst düzey `inputIncomplete` işaretini ayarlar; gözlem kancaları bunu stdin'de `input_incomplete: true` olarak alır. Çalıştırıcı bu işaretle eşleşen engelleyici kancaları çalıştırmadan bloklar/reddeder; eşleşmeyen olaylar değişmeden ilerler. Eklenti ayrıca eksik engelleyici girdiden türetilen kararları yok sayar. `UserPromptSubmit` `additionalContext` değeri oturum ve mesaj kimliği başına kuyruğa alınır ve saklanan oturum bağlamında o mesaj kimliği son teslim edilmiş kullanıcı mesajı olduğunda `context` kancasıyla mevcut kullanıcı mesajına metin parçası olarak enjekte edilir; ikinci bir ardışık kullanıcı mesajı eklemez ve kalıcı istemi asla değiştirmez. Sonraki model adımları ve yeniden denemeler bağlamı yeniden alır; eski teslim edilmiş kayıtlar atılır, iptal ve silinen turlar bağlamı atar ve geç geri çağırmaları reddeder, kesilen veya başarısız yürütmeler kuyruktaki istem kayıtlarını korur. `PreToolUse` `additionalContext` değeri tamamlanan araç sonucuna `execute.after` içinde eklenir; `SessionStart` `additionalContext` değeri paylaşılan haritada oturum başına kuyruğa alınır, bekleyen promise hemen kaydedilir, ilk model adımı en fazla 1.000 ms bekler ve geç gelen yanıtlar sonraki adıma taşınmak yerine atılır. İlk adım, bekleyen SessionStart isteği olmasa bile oturumu adım atmış olarak işaretler; böylece geç gelen `session.created` gözlemlenir ama bağlamı sonraki tura taşınmak yerine atılır ve bekleyen SessionStart isteği olmayan var olan oturumlar sonraki istemlerde beklemez. Paylaşılan bağlam toplamda 512 KiB ile sınırlanır, en eski önce çıkarılır ve eklenti örnekleri arasında silme/kesme ve geç yanıtlarda temizlenir; paylaşılan oturum dönemi haritası 2.000 kayıt tavanını her eklemede uygular; `Stop` ise sahte bloklama olmadan yalnızca gözlem olarak kalır.
6. **Geri çağırma rotası** `POST /api/openchamber/hooks/event`, JSON ayrıştırmadan önce aynı makine ajan aracı yetkilendirmesi ve Bearer belirteci ister ve boş olmayan mutlak bir `directory` bekler; sunucu çalışma dizinine geri düşme yoktur. Gövde `{ event, directory, sessionID?, data?, inputIncomplete? }` kabul eder; `inputIncomplete` yalnızca eşleşen bir engelleyici kanca varsa bloklar/reddeder ve gözlem kancası stdin'ine `input_incomplete: true` olarak iletilir. Engelleyici olaylar (`UserPromptSubmit`, `PreToolUse`, `PermissionRequest`) yapılandırılmış geri çağırma başarısız olur veya zaman aşımına uğrarsa kapalı kalır (fail closed); etkin olmayan köprü işlem yapmaz.

Yalnızca engelleyici olaylar bir işlemi reddedebilir. `PostToolUse` araç sonucunu değiştiremez; model olayları yalnızca gizli olmayan yönlendirme alanlarını açığa çıkarır.

### 3. Kalıcı ve harici sözleşmeler

| Sözleşme | Konum / biçim | Notlar |
| --- | --- | --- |
| Global kanca tanımları | `<dataDir>/hooks.json` | Bilinmeyen üst düzey alanlar yeniden yazımda korunur. |
| Proje kanca tanımları | `.openchamber/project.json` → `hooks` | Proje yapılandırma çalışma zamanı üzerinden yazılır; onaylar depoda tutulmaz. |
| Onaylar | `<dataDir>/hook-approvals.json` | Global için `global`; proje için `projects[<kanonik proje dizini>]`. |
| Kancalar API'si | `GET/PUT /api/hooks` | Okuma rotaları geçersiz/okunamayan durumu bildirir; yazmalar dosyaları değiştirmeden `409` döner. |
| Kanca geri çağırma | `POST /api/openchamber/hooks/event` | Yetkili; 2 MiB gövde sınırı; boş olmayan mutlak `directory` ile `{ event, directory, sessionID?, data?, inputIncomplete? }` doğrulanır; sunucu çalışma dizinine geri düşme yoktur. |
| Eklenti üretimi | `<instance>/hooks/openchamber-hooks` | Yönetilen eklenti her örnek için yeniden üretilir; `OPENCHAMBER_AGENT_TOOL_URL` tanımlıyken harici köprü kurulumu pasiftir. |

Doğrulama sınırları: kapsam başına en fazla 100 kanca, `^[A-Za-z0-9._-]{1,80}$` ile eşleşen benzersiz kimlikler, 1–120 kırpılmış karakter isim, 1–20.000 kırpılmış karakter komut, en fazla 500 karakter ve geçerli JavaScript düzenli ifadesi olan eşleyiciler, 1.000–300.000 ms zaman aşımı (varsayılan 60.000), katalogla sınırlı olaylar.

### 4. Arayüz ve çalışma zamanı yüzeyleri

- **Paylaşılan arayüz:** OpenCode altında Eklentiler'in yanında Ayarlar sayfası; paket/özel gruplama; oluşturma/düzenleme/silme diyalogları; global/proje kapsamı değişince hedefe bağlı durum sıfırlama; arama kayıtları; sayfa başlığı/üst verisi; eşlik testli 17 dil kataloğu.
- **Web / Desktop Electron:** paylaşılan Ayarlar arayüzü; sunucu rotaları, çalıştırıcı, yönetilen eklenti ve harici köprü her ikisinin kullandığı web sunucusunda çalışır.
- **VS Code:** Kancalar sayfası VS Code'da gizlenir; paylaşılan sunucu sözleşmeleri kullanılabilir kalır.
- **Mobil:** `hooks`, paylaşılan mobil arayüzde sayfaya ulaşılabilmesi için mobil ayarlar gezintisine kaydedilir.
- **Relay:** relay kodu veya taşıma değişikliği yoktur.

### 5. Hatırlanması gereken kararlar

- Yalnızca kimlik yerine parmak izi onayı: harici düzenlemeler değişen bir komutu sessizce çalıştıramaz.
- Onayların depo dışında tutulması: depoya işlenen proje dosyaları kendi komutlarını onaylayamaz.
- Sunucu sahipliğinde çalıştırma: arayüz ve eklenti için tek zorlama noktası; düzenlemeler için eklenti yeniden yazılmaz.
- Engelleyici istem reddi, sabitlenmiş OpenCode sürümünde tipli ret API'si olmadığı için OpenCode'un istem kancasından hata fırlatılarak yapılır. Bu deneysel olarak etiketlenir.
- Engelleyici geri çağırma hataları kapalı kalır; yalnızca gözlem geri çağırmaları ateşle-unut çalışır.
- Model istek başlıkları kimlik bilgisi içerebildiği için iletilmez.
- Arayüz kancaları `Ad (Olay)` adındaki paket sonekine göre gruplar; sonek geçerli bir olay adıysa paket grubu, değilse çevrilmiş Özel grubu kullanılır.
- Tanımlar onaylardan önce yazılır; böylece başarısız tanım yazımı onayları değiştirmez, başarısız onay yazımı ise yeni tanımları onaysız bırakır (fail closed).
- Bağlı worktree'ler (iç içe olanlar dahil) kancaları worktree checkout'unda çalıştırır; kayıtlı alt projeler, alt modüller ve ayrı git dizini düzenleri sahip proje kökünü korur.
- Zaman aşımı düzenleyicisi milisaniye hassasiyetine kadar ondalık saniye kabul eder; böylece harici olarak saklanan `timeoutMs` değerleri düzenleme gidiş-dönüşünde korunur.
- Yalnızca mesaj içeren `PermissionRequest` çıktısı mevcut etkiyi değiştirmeden mesajı günceller; çağıran `allow`/`ask` etkisi vermediyse yalnızca mesaj içeren sonuç döner.
- `PreToolUse` için `permissionDecision: "ask"` bütün denetimler bittikten sonra süre sınırı olmadan yanıt bekler. Kartta yapılacak işlem ve varsa ajanın açıklaması görünür. **Teknik ayrıntılar** bölümünde komutu ve biliniyorsa çalışma dizinini görebilirsiniz. **Ret** veya **Bu seferlik izin ver** seçeneklerinden birini seçin. Ret, hata, kesinti veya kartı kapatma işlemi durdurur. Sohbet mesajı izin vermez. `hookSpecificOutput.lockInput: true` o kancadan itibaren girdi değişikliğini engeller.
- **Bu oturumda izin ver** seçeneğinin altında hangi işlemlerin tekrarlanabileceği yazar. Örneğin aynı depodaki başka bir PR’ı okumak için aynı izin kullanılabilir. İş akışı durumu, Git durumu, dosya farkları ve geçmiş için ayrı ayrı izin gerekir. Kaynak dosyalarını ve belgeleri okuma izni karttaki dizinle sınırlıdır. Git farkı ve geçmişi için oturum izni yalnızca sorguda bu dosyalardan biri açıkça belirtildiğinde geçerlidir. Aramalarda ve diğer araçlarda yalnızca birebir aynı işlem tekrarlanabilir. Salt okunur olduğu doğrulanamayan komutlar her seferinde onay ister. Oturumda bilgisayar değiştirmek mümkünse veya ortam ayarları komutu başka bir hedefe yönlendirebiliyorsa yeniden onay istenir. Kancalar her çağrıda çalışır. İzin yalnızca aynı oturum, dizin, ajan ve kurallar için bellekte tutulur.
- Engelleyici kanca komut hataları eklentide olduğu gibi çalıştırıcıda da kapalı kalır (fail closed); gözlem hataları bloklamadan kaydedilir. Çıktı taşması (`outputTruncated`) ve JSON nesnesi olmayan boş olmayan stdout (geçersiz JSON, günlük artı karar JSON'u, diziler veya skalerler) engelleyici olaylarda hatadır; çıkış `0` ile boş veya yalnızca boşluk içeren stdout ise geçerli bir kararsızlık sonucudur.
- Kısaltılan geri çağrı alanları tüm alanı `{ truncated, preview }` işaretiyle değiştirmek yerine yapıyı ve tipleri korur ve engelleyici ile gözlem olaylarında üst düzey `inputIncomplete` işaretini ayarlar; gözlem kancası stdin'i `input_incomplete: true` taşır. JSON'u sığan değerler dengesiz boyutlu, derin iç içe veya 1.000'den fazla dizi öğeli olsa bile kısaltmadan önce tek ve sınırlı boyut geçişiyle tam korunur. Eşleşen engelleyici kancalar çalıştırılmadan bloklanır/reddedilir; eşleşmeyen olaylar bozulmaz.
- `PreToolUse` bağlamı araç sonucuyla taşınır. `SessionStart` her yeni oturumda çalışır. Alt oturumlarda ayrıca `SubagentStart` tetiklenir. Bu olay alt ajanla eşleşir ve ayrı bir üst oturum kimliği gerektirir. İki çağrı eş zamanlı başlar. İlk model adımı toplamda en fazla 1.000 ms bekler. İki yanıtın toplam sınırı 64 KiB'dir. `SessionStart` bağlamı önceliklidir ve geçmişte kalır. `SubagentStart` bağlamı yalnızca alt ajanın ilk model isteğine eklenir. Geçmişe veya bu oturumdan oluşturulan yeni oturumlara aktarılmaz. Başlangıç bildirimleri ilk adımda görünür. Geç gelen yanıtlar atılır.
- Paylaşılan bekleyen bağlam toplamda 512 KiB ile sınırlanır, en eski önce çıkarılır ve eklenti örnekleri arasında silme/kesme ve geç yanıtlarda temizlenir; etkin olmayan/geri çağırmasız örnekler yaşam döngüsü tekilleştirme kayıtlarını tüketmez. Paylaşılan oturum dönemi haritası 2.000 kayıt tavanını sonraki temizliği beklemeden her eklemede uygular.
- Yanıt beklemesi gereken sorularda `awaitAnswer: true` kullanın. `Stop` oturum boşa geçerken çalışır. `2` çıkış kodu, `block`, `deny` veya `continue: false` yeni bir model adımı başlatmadan uyarı gösterir. İş yapmayan `Stop` komutu `0` çıkış koduyla `hookSpecificOutput.skipped: true` döndürebilir. Atlanan işlemler başarılı sayılmaz.
- [Kancaların bildirdiği sonuçları](../packages/web/server/lib/hooks/DOCUMENTATION.md#timeline-results) arayüz dilinde görmek için son yanıtın altındaki kartı açın. Teknik ayrıntılar başlangıçta kapalıdır. Sonraki turda önceki sonuç sohbet geçmişine eklenebilir. `0` çıkış kodu tek başına bellekte arama yapıldığını, kayıt oluştuğunu veya bekleyen bir soru olduğunu doğrulamaz. [İsteğe bağlı adaptör yaması](../scripts/hooks/lifecycle-adapter.patch) eski adaptör içindir ve v1 sonuç üreticisine uygulanmaz.

Tam gerekçeler ve olay eşleme tablosu: [`packages/web/server/lib/hooks/DOCUMENTATION.md`](../packages/web/server/lib/hooks/DOCUMENTATION.md).

### 6. Şimdiye kadar yapılan doğrulamalar

| Kontrol | Sonuç |
| --- | --- |
| `NODE_OPTIONS=--max-old-space-size=6144 PATH="/tmp/opencode/bun/node_modules/.bin:$PATH" bun run check:changed` | Geçti: tip kontrolü, lint, ölü kod, ratchet ve dosya boyutu. Log: `/tmp/opencode/check-changed-final-full.log`. |
| `bun run build` | Geçti: UI/web/VSCode/Electron derlemesi tamamlandı (`Done in 49.86s`). Log: `/tmp/opencode/build-final.log`. |
| Odaklı sunucu testleri (`packages/web` altında kanca testleri ve OpenCode köprü/yapılandırma testleri için `bun x vitest run`) | 6 dosya, 110 test geçti. |
| Odaklı arayüz testleri (`HooksPage.test.tsx` ve `hooks-settings.i18n.test.ts` üzerinde `bun test`) | 2 dosya, 9 test geçti, 2.478 `expect()` çağrısı. |
| Tam testler (`LC_ALL=C LANG=C bun run test`) | scripts 72/72, sdk 47/47, ui 2.052/2.052, vscode 92/92; electron 128/129 dosya ve web 951/970 dosya geçti. Kalan hatalar ilgisiz ortam/paralel zaman aşımı testleri: electron `ssh-manager.test.mjs` sistemde `opencode` CLI olmamasını bekliyor ama `/usr/bin/opencode` var; web hataları cli stop, register-server-sources zaman aşımı, npm izinleri, dev-server page-probe zaman aşımları, git worktree arşivi ve shared contracts/settings ECONNREFUSED. Varsayılan `tr_TR.UTF-8` dili ayrıca `scripts/verify/stand.test.mjs` testini Git hata metni Türkçe olduğu için düşürüyor; `LC_ALL=C` ile geçiyor. Loglar: `/tmp/opencode/full-test-final-c.log`, `/tmp/opencode/web-test-final.log`. |
| Worktree yeniden başlatması öncesi canlı geri çağırma kontrolleri | `UserPromptSubmit` → 200 `{"ran":3}`; `PreToolUse` → 200 `{"ran":2}`. |
| Yapılandırılmış 15 kancayla canlı test (2026-12-26) | `repo-guard` `rm -rf` ve `.env` okumasını engelledi; güvenli `shell` 2 kanca çalıştırdı; `UserPromptSubmit` 3; `SessionStart` 4; `Stop` 3; `SessionEnd`, `PreCompact`, `Interrupt` birer kanca; `PostToolUse` 0 (yapılandırılmış kanca yok). Hooks deposu testleri: repo-guard 5/5, learning-bridge 3/3, Python derleme geçti. Canlı OpenCode oturum oluşturma/silme işaretçi testi, location başına plugin örnekleri nedeniyle yaşam döngüsü callback'lerinin çoğaldığını ortaya çıkardı (düzeltme öncesi tek olay için 22 callback); event-id dedupe düzeltmesinden sonra bir oluşturma/silme tam olarak 1 `SessionStart` ve 1 `SessionEnd` üretti. Test kancaları kaldırıldı ve önizleme 15 onaylı/etkin kancaya geri yüklendi. |
| İzole dev önizleme | API `3901` üzerinde `/health` hazır, yönetilen OpenCode ayrılmış loopback portunda; `/api/hooks` 15 global kanca döndürdü, tamamı onaylı ve etkin (kanıt çekimi sonrası geri yüklendi). |
| Eklenti yükleme kontrolü | Yönetilen OpenCode `cbm-augment.ts`, `superpowers-loader`, `hindsight-wrapper` ve `openchamber-hooks` eklentilerini yükledi; o izole çalıştırmada eski global eklentiler yüklenmedi. |
| İzolasyon kontrolü | Mevcut servis PID `93870` dokunulmadı; izole önizleme `/tmp/opencode/openchamber-electron-preview` ve `/tmp/opencode/openchamber-electron-preview-ud` kullandı. |

#### 6a. Runtime matrisi

| Runtime | Ne çalıştırıldı ve görüldü |
| --- | --- |
| Web | Linux'ta izole önizlemeye (`http://127.0.0.1:5173`) karşı headless Chrome: Ayarlar > Kancalar açıldı; 5 paket grubu ve 15 kanca görüntülendi; Kanca ekle diyaloğu açıldı, boş gönderim `Ad gerekli.` doğrulaması verdi; proje yokken Proje kapsamı devre dışıydı. |
| Desktop (Electron) | CDP portu `9333` üzerinden gerçek fare girdisiyle sürülen izole `electron:dev` penceresi: Ayarlar > Kancalar açıldı; 5 paket grubu ve 15 kanca görüntülendi; Kanca ekle diyaloğu açılıp kapatıldı. |
| VS Code | `packages/vscode` kaynağı değişmedi. Ayarlar metadata kontrolü `hooks` için `visibleWeb: true`, `visibleVSCode: false` döndürdü; sayfa VS Code'da gizli kalıyor. |
| Hosted mobil | `/mobile.html` üzerinde 390×844 headless Chrome: Ayarlar > Kancalar açıldı; 5 grup ve 15 kanca görüntülendi; yatay taşma yok. |
| Capacitor mobil | Hosted mobil ile aynı paylaşılan mobil arayüz kodu; Capacitor kabuğu / iOS Simulator'da ayrıca çalıştırılmadı. |
| Relay | Burada çalışmaz; relay kodu veya taşıması değişmedi. |

#### 6b. Bağımsız inceleme

İki bağımsız `review-changes` turu bloklayıcı bulgu vermedi. İlk tur yedi küçük sorun bildirdi (zaman aşımı milisaniye gidiş-dönüşü, iç içe bağlı worktree çalışma dizini, onay/tanım yazım sırası, kayıt sırasında açık kalan kontroller, bayat proje kapsamı durumu, geri çağırma dizini geri düşmesi ve yalnızca mesaj içeren izin çıktısı); tümü `fix(hooks): harden runtime edge cases` ve `fix(ui): handle hook settings edge cases` commit'lerinde regresyon testleriyle düzeltildi. Doğrulama turu yedisini de onayladı ve iki küçük takip sorunu bildirdi (alt modül/ayrı git dizini ve kayıtlı alt proje çalışma dizini koruması, ayrıca çift dilli belgede hâlâ isteğe bağlı `directory` görünmesi); ikisi de testler ve bu belge güncellemesiyle düzeltildi.

#### 6c. Görsel kanıtlar (commit edilmiş arşiv)

Güncel özellik HEAD'inden izole önizlemede İngilizce arayüzle 1440×1100 (geniş) ve 390×844 (dar), açık ve koyu temalarda alındı. Onaysız kanca durumları geçici bir `lint-check (PostToolUse)` tanımıyla yakalandı; onay uyarısı, satırdaki uyarı etiketi ve onay diyaloğu görüntülendi, ardından orijinal kancalar ve onaylar geri yüklendi. Ayarlar > Kancalar yeni bir sayfa olduğu için anlamlı bir önceki durum ekran görüntüsü yoktur. Dosyalar bu fork dalı için açık bakımcı talebiyle [`docs/evidence/opencode-hooks/`](evidence/opencode-hooks/MANIFEST.md) altında manifest ile arşivlendi.

- [`wide-light-hooks.png`](evidence/opencode-hooks/wide-light-hooks.png)
- [`wide-dark-hooks.png`](evidence/opencode-hooks/wide-dark-hooks.png)
- [`wide-light-add-dialog.png`](evidence/opencode-hooks/wide-light-add-dialog.png)
- [`wide-dark-approval-warning.png`](evidence/opencode-hooks/wide-dark-approval-warning.png)
- [`wide-dark-approval-row.png`](evidence/opencode-hooks/wide-dark-approval-row.png)
- [`wide-dark-approval-dialog.png`](evidence/opencode-hooks/wide-dark-approval-dialog.png)
- [`narrow-light-hooks.png`](evidence/opencode-hooks/narrow-light-hooks.png)
- [`narrow-light-hooks-list.png`](evidence/opencode-hooks/narrow-light-hooks-list.png)
- [`narrow-dark-hooks.png`](evidence/opencode-hooks/narrow-dark-hooks.png)
- [`narrow-dark-hooks-list.png`](evidence/opencode-hooks/narrow-dark-hooks-list.png)
- [`narrow-dark-add-dialog.png`](evidence/opencode-hooks/narrow-dark-add-dialog.png)

Hook notice zaman çizelgesi görünürlüğü (`feat/hook-management` dalından `e2ec69616e` ile birleştirildi) ayrıca 2026-12-27'de izole Linux x64 AppImage 2.12.1 derlemesinde doğrulandı: başarısız `SessionStart`/`UserPromptSubmit` kancaları kalın kırmızı ve genişletilebilir satırlar, başarılı `SessionStart` kancası ise gri özet satırı olarak görünüyor. Ekran görüntüleri, hesaplanan stiller ve doğrulama günlükleri manifestteki "Hook notice timeline verification" bölümündedir: [`hook-notice-fail-live.png`](evidence/opencode-hooks/hook-notice-fail-live.png), [`hook-notice-fail-expanded-live.png`](evidence/opencode-hooks/hook-notice-fail-expanded-live.png), [`hook-notice-ok-live.png`](evidence/opencode-hooks/hook-notice-ok-live.png) ve [`live-hook-notices-verify.md`](evidence/opencode-hooks/live-hook-notices-verify.md).

Upstream `CONTRIBUTING.md` normalde görsel kanıtı PR açıklamasında bekler ve dala commit edilen kanıtı (`evidence-in-branch`) işaretler. Upstream PR açmadan önce bu dal arşivini tutup dosyaları PR açıklamasından bağlamaya/yüklemeye veya upstream kuralına sıkı uymak için dalın dışına taşımaya karar ver.

İzole önizleme ayarları: veri `/tmp/opencode/openchamber-electron-preview`, kullanıcı verisi `/tmp/opencode/openchamber-electron-preview-ud`, host `127.0.0.1`, arayüz `5173`, API `3901`, izole `OPENCODE_CONFIG_DIR=/tmp/opencode/openchamber-electron-preview/opencode-config`.

### 7. PR açmadan önce kalan işler

1. Feature request [#9613](https://github.com/openchamber/openchamber/issues/9613) açıldı; [`CONTRIBUTING.md`](../CONTRIBUTING.md) uyarınca bakımcı kabulünü veya kapsam onayını bekle, sonra PR'da `Fixes #9613` (veya kararlaştırılan issue) bağla.
2. Upstream PR kabulü için görsel kanıtın nasıl sunulacağına karar ver: dosyalar talep üzerine bu fork dalında `docs/evidence/opencode-hooks/` altında commit edildi; upstream normalde kanıtı PR açıklamasında bekler ve `evidence-in-branch` işaretler.
3. Capacitor kabuğu ayrıca iddia edilecekse Capacitor kabuğu / iOS Simulator'da çalıştır; şu anda paylaşılan mobil arayüz hosted mobil `/mobile.html` üzerinden doğrulandı.
4. Son birleştirilmiş PR'ları incele (kontrol edilen örnekler: #9524, #9526) ve [`PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md) şablonunu tam uygula: What and why, Affected surfaces/runtime matrisi, Validation, Live run, Visual evidence, Known problems.
5. `feat/hook-management` dalını fork'a push et ve cross-repo PR'ı `openchamber/openchamber` base `main` hedefine yalnızca yetkiyle aç.
6. Daha sonraki düzeltmeleri `feat/hook-management` dalında tut (`main` asla) ve son HEAD üzerinde gerekli kontrolleri yeniden çalıştır.

### 7a. Commit paketleri

Dal, incelenebilir commit'lere bölünmüştür:

1. `feat(hooks): add hook definitions and approval runtime` — olay kataloğu, doğrulama, parmak izleri, tanım depolama ve onaylar.
2. `feat(hooks): add hook runner, callback API and plugin source` — komut çalıştırıcı, yetkili geri çağırma rotası, eklenti üretim kaynağı, sunucu bağlantıları ve modül belgesi.
3. `feat(opencode): deliver approved hooks through plugins` — yönetilen ve harici OpenCode eklenti entegrasyonu ve testleri.
4. `feat(i18n): add hooks settings translations` — 17 dil kataloğu ve anahtar/yer tutucu eşlik testi.
5. `feat(ui): add Hooks settings page with package grouping` — Ayarlar arayüzü, API istemcisi, hedefe bağlı durum, gezinti/arama/üst veri bağlantıları ve arayüz testleri.
6. `docs(hooks): add bilingual development and PR handoff` — bu çift dilli geliştirme/PR kaydı.
7. `fix(hooks): harden runtime edge cases` — sunucu inceleme düzeltmeleri: worktree çalışma dizini, yazım sırası, geri çağırma dizini, yalnızca mesaj izin davranışı, testler ve modül belgeleri.
8. `fix(ui): handle hook settings edge cases` — zaman aşımı hassasiyeti ve doğrulama metinleri, kayıt sırasında kontroller, proje kapsamı sıfırlama, testler.
9. `docs(hooks): record review, runtime matrix and visual evidence` — çift dilli teslim güncellemesi.
10. `docs(hooks): archive visual evidence and link feature request #9613` — bu fork dalı için commit edilen ekran görüntüleri, manifest ve issue bağlantısı.
11. `fix(hooks): dedupe lifecycle events across plugin locations` — OpenCode'un location başına plugin örnekleri arasında global yaşam döngüsü olay callback'lerini tekilleştirme, regresyon testi ve modül belgesi güncellemesi.

### 8. Dosya haritası

- `packages/web/server/lib/hooks/` — olaylar, çalışma zamanı, çalıştırıcı, eklenti, rotalar, testler ve modül `DOCUMENTATION.md`.
- `packages/web/server/lib/opencode/managed-config-file.ts` — yönetilen kancalar eklentisini üretir.
- `packages/web/server/lib/opencode/external-plugin-bridge.ts` — kancalar kurulumunu harici eklenti köprüsüne gömer.
- `packages/web/server/lib/server-frame/common-request-middleware.ts` — `/api/hooks` gövde ayrıştırma.
- `packages/web/server/lib/server-frame/feature-routes-runtime.ts`, `packages/web/server/runtime.ts` — çalışma zamanı ve rota bağlantıları.
- `packages/ui/src/components/sections/hooks/` — `HooksPage.tsx`, testler ve dışa aktarımlar.
- `packages/ui/src/hooks/useHooksSettings.ts`, `useTargetScopedState.ts` — hedefe bağlı yükleme ve durum sıfırlama.
- `packages/ui/src/lib/hooks.ts`, `packages/ui/src/lib/settings/search-hooks.ts` — API istemcisi ve ayar araması.
- `packages/ui/src/lib/i18n/messages/hooks-settings.i18n.ts` ve 17 dil kataloğu — arayüz metinleri ve eşlik testi.
- `packages/ui/src/components/views/SettingsView.tsx`, `packages/ui/src/lib/settings/metadata.ts`, `pageTitle.ts`, `search.ts`, `packages/ui/src/apps/mobileSettingsNavigation.ts` — gezinti, üst veri, başlık ve arama bağlantıları.
- `packages/ui/src/components/sections/DOCUMENTATION.md` — arayüz modül belgesi.
- `packages/web/server/lib/opencode/DOCUMENTATION.md` — yönetilen/harici eklenti sözleşmesi güncellemesi.

### 9. Bilinen açık işler

- Feature request [#9613](https://github.com/openchamber/openchamber/issues/9613) açık; PR'da `Fixes #9613` bağlamadan önce bakımcı kabulü / onaylı kapsam bekliyor.
- Görsel kanıtlar talep üzerine bu fork dalında `docs/evidence/opencode-hooks/` altında arşivlendi; upstream PR kabulü normalde kanıtı PR açıklamasında bekler ve dala commit edilen kanıtı işaretler.
- OpenChamber GitHub entegrasyon token'ı `emoculan` olarak issue açabiliyor; `gh` CLI kimlik doğrulaması hâlâ geçersiz, bu yüzden CLI tabanlı gist yüklemesi/PR açma yeniden kimlik doğrulanana veya API/UI kullanılana kadar yok.
- Capacitor mobil / iOS Simulator kabuğu ayrıca çalıştırılmadı; paylaşılan mobil arayüz hosted mobil `/mobile.html` üzerinden doğrulandı.
- Uygulanan özellikte veya incelemede bloklayıcı sorun kalmadı; yukarıdaki tam test hataları ilgisiz ortam/test varsayımlarıdır.
- `UserPromptSubmit` `additionalContext` değeri oturum ve saklanan mesaj kimliğiyle eşleşen mevcut kullanıcı mesajına metin parçası olarak iletilir; ardışık kullanıcı rolü oluşturmaz, kalıcı kullanıcı istemini asla değiştirmez, sonraki model adımlarında ve yeniden denemelerde yeniden uygulanır ve iptal edilmiş, bloklanmış veya farklı oturumdaki bir tura bağlanamaz; kesilen veya başarısız yürütmeler kuyruktaki istem kayıtlarını korur.
- `experimental.idle` turun tamamlanmasını engelleyemez. `SessionStart` ve `SubagentStart` bağlamının iletilmesi için oturumun eklenti abone olduktan sonra oluşturulması ve ilk `experimental.step` adımına ulaşması gerekir.
- Değişiklikler `feat/hook-management` dalında commit edildi; `main` `e4c510179` konumunda dokunulmadan duruyor. Push/PR yapılmadı.
