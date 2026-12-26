# Hooks

## Ownership

This folder owns OpenChamber's user-defined hooks: definitions, fingerprint approvals, the event catalogue, the server-side command runner, the OpenCode plugin source and the authenticated callback route. `packages/ui/src/components/sections/hooks/HooksPage.tsx` is the Settings page and `packages/ui/src/lib/hooks.ts` its API client.

- `events.ts` owns the hook shape, event catalogue, validation, fingerprints and matcher targets.
- `runtime.ts` owns definitions in `<data dir>/hooks.json` and `.openchamber/project.json` (`hooks` key, written through `../projects`), approval records in `<data dir>/hook-approvals.json`, and resolving the effective approved hooks for a session directory.
- `runner.ts` runs matching commands with the event JSON on stdin and merges their exit codes and JSON decisions.
- `plugin.ts` materializes the managed OpenCode plugin (`hooks/openchamber-hooks`) and exports the helpers and setup code embedded in the external local plugin bridge (`../opencode/external-plugin-bridge.ts`).
- `routes.ts` serves `GET/PUT /api/hooks` for Settings and `POST /api/openchamber/hooks/event` for plugins.

## Invariants

- **Only approved, enabled hooks can spawn.** `resolveEffectiveHooks` includes a hook only when `enabled` is true and the approval record for its scope stores the current fingerprint. It never treats a missing, unreadable or invalid approvals file as approval.
- **Approval is per scope and per fingerprint.** The fingerprint is SHA-256 over a versioned JSON array of `id`, `name`, `event`, `matcher`, `command`, `timeoutMs` and `enabled`, so changing any field — including toggling `enabled` — requires new approval. Global approvals live under `global`; project approvals live under `projects[<canonical project directory>]` (`realpath`, falling back to `resolve`), never inside the repository. A project hook with the same id and content as a global hook is not approved by the global approval.
- **Settings writes approve only named hooks.** `PUT /api/hooks` accepts `{ hooks, approveIds }`. Definitions are replaced as a whole list for the selected scope; approval records are created only for ids listed in `approveIds` (which must exist in the submitted list), and removed for ids no longer in the list. Saving or toggling a hook in Settings sends its id; editing externally does not.
- **Read failure is not empty success.** An unreadable or malformed global definitions file, project hooks value, shared project file or approvals file is reported as `status: 'invalid'` by the read routes and refuses writes with `409` without changing the file. Storage errors keep their own codes (`global_hooks_invalid`, `global_hooks_unreadable`, `project_hooks_invalid`, `project_config_invalid`, `project_checkout_missing`, `project_id_unsupported`, `approvals_invalid`, `approvals_unreadable`). Unknown top-level fields of both data files survive rewrites; files are replaced through a temporary sibling under a per-runtime mutation queue.
- **Execution fails closed.** If the approvals file cannot be read, no hook runs. If global definitions are invalid, global hooks are skipped; if a project's file or hooks are invalid, that project's hooks are skipped; the other valid scope still runs. An unexpected callback failure answers `500` rather than `{ ran: 0 }`, and the plugin fails closed for blocking events when a configured callback times out, cannot be reached or answers non-2xx.
- **Definitions stay prototype-safe.** Hook lists, approval maps and serialized maps rebuild entries with `Object.defineProperty`, so ids such as `__proto__` remain ordinary keys (ids must match `^[A-Za-z0-9._-]{1,80}$`).
- **Validation lives at the boundary.** A scope holds at most 100 hooks; ids are unique; names are 1–120 trimmed characters; commands are 1–20,000 trimmed characters; matchers are at most 500 characters and, when non-empty, compile as a JavaScript `RegExp`; timeouts are integers from 1000 to 300,000 ms (default 60,000); events must be in the catalogue. Stored definitions may omit `matcher`, `timeoutMs` and `enabled` (defaults `""`, 60,000 and true); a wrong present type or value is invalid.
- **Matchers test one target per event.** An empty matcher matches everything; otherwise the regex is tested without flags against: the agent id (`UserPromptSubmit`, `SessionStart`), tool name (`PreToolUse`, `PostToolUse`), permission action (`PermissionRequest`), `providerID/modelID` (`PreCompact`, `ModelRequest`, `ModelResolve`), interrupt reason (`Interrupt`), or the empty string (`SessionEnd`, `Stop`). Invalid stored regexes never match.
- **Commands run one at a time in scope order** (global hooks, then project hooks of the owning project), with the project root as cwd. A session inside a registered subproject uses that project's root, a linked worktree whose hooks come from its primary project runs in the worktree's top-level checkout, and a session no registered project owns uses its own directory. The shell inherits the server environment plus `OPENCHAMBER_HOOK_EVENT`, `OPENCHAMBER_HOOK_ID` and `OPENCHAMBER_HOOK_NAME`, spawns detached on POSIX so timeouts can signal the whole process group, and on Windows uses `taskkill /T /F`. Output is capped at 64 KiB per stream. A timeout answers from the timer after killing the tree instead of waiting for `close`. A run has an overall budget of 840,000 ms (`HOOKS_RUN_BUDGET_MS`); each hook's timeout is clamped to the remaining budget. If the budget runs out before matching blocking hooks finish, `PreToolUse` and `UserPromptSubmit` return a block reason and `PermissionRequest` returns `deny`; observe-only events simply stop.
- **The stdin/exit contract is Codex-like.** Stdin is one JSON object with `hook_event_name`, `hook_id`, `hook_name`, `hook_scope`, `cwd`, `directory`, optional `session_id`, and the event fields. Exit `0` continues; non-empty object JSON on stdout may return decisions. Exit `2` blocks with the reason taken from trimmed stderr, then JSON `reason`/`hookSpecificOutput` reason, then `Blocked by hook "<name>"`. Any other exit code, spawn failure, timeout or unparseable stdout is a non-blocking error. Observe-only events ignore exit 2 and JSON decisions.
- **Decision shapes are event-specific.** `UserPromptSubmit` reads `decision: "block" | "deny"` + `reason` and `hookSpecificOutput.additionalContext` / `additionalContext`. `PreToolUse` reads `decision: "block" | "deny"`, `hookSpecificOutput.permissionDecision: "deny"` + `permissionDecisionReason`, and `hookSpecificOutput.updatedInput` / `updatedInput` (fed to later hooks). `PermissionRequest` reads `decision`/`hookSpecificOutput.permissionDecision` as `allow`, `ask`, `deny` (or `block` as `deny`) and `message`/`reason`; deny stops later hooks. Blocking tool/prompt hooks stop later hooks.
- **The callback route is authorized and never trusts its body.** `POST /api/openchamber/hooks/event` requires `agentToolRuntime.authorizeRequest` (same-machine socket and Bearer token) before any JSON parsing, and validates `{ event, directory?, sessionID?, data? }`; the JSON body limit is 2 MiB. `/api/hooks` body parsing is listed in `../server-frame/common-request-middleware.ts`.
- **Plugins read definitions on every callback and bound their payloads.** The managed plugin and the external bridge setup always register the OpenCode hooks. Actionable events await the callback and apply documented decisions; blocking events (`UserPromptSubmit`, `PreToolUse`, `PermissionRequest`) fail closed when a configured callback fails or times out, while an inactive callback (no credentials or no bridge connection) is a no-op. Large fields (`prompt`, `tool_input`, `resources`, results and metadata) are capped by UTF-8 byte size and replaced by `{ truncated: true, preview }` when over the limit, keeping the request below the route's 2 MiB body limit; metadata and errors use a 64 KiB cap. Observation events call the callback fire-and-forget and never delay or fail OpenCode. The callback timeout (900,000 ms) exceeds the server run budget by 60,000 ms so the server's fail-closed budget answer arrives first. The external setup is inactive in a managed OpenCode (`!process.env.OPENCHAMBER_AGENT_TOOL_URL`). No config reload is needed for hook definition or approval changes.

## Event mappings and limits (v1)

| Event | OpenCode integration | Blocking / matcher target | Limits |
| --- | --- | --- | --- |
| `UserPromptSubmit` | `ctx.session.hook("prompt")` | Blocking; agent id | Runs once at prompt admission, not before each model call. The prompt event has no typed agent, so the plugin reads it from `ctx.session.get` when present. OpenCode exposes no typed prompt-rejection API, so block and `additionalContext` rely on throwing from the prompt hook and appending to `prompt.text`; retries can run hooks again; synthetic messages, shell messages, compaction and move controls skip it. |
| `PreToolUse` | `ctx.tool.hook("execute.before")` | Blocking; tool name | Runs immediately before the tool; reject by throwing from the hook. `updatedInput` replaces the whole tool input. |
| `PostToolUse` | `ctx.tool.hook("execute.after")` | Observe only; tool name | Cannot change or undo the tool result. |
| `PermissionRequest` | `ctx.permission.hook("evaluate")` | Blocking; permission action | Runs only after configured rules produce `allow` or `ask`; an explicit rule `deny` skips hooks. Runs for both allow and ask results, and setting `effect` replaces the final decision. |
| `PreCompact` | `ctx.session.hook("compaction")` | Experimental; observe only; `provider/model` | Runs before OpenCode starts a compaction; cannot cancel it and receives only the message count. |
| `SessionStart` | `ctx.event.subscribe` `session.created` | Experimental; observe only; agent id | Only session creation events after the plugin is subscribed; asynchronous, not other session start paths. |
| `Interrupt` | `ctx.event.subscribe` `session.execution.interrupted` | Experimental; observe only; reason | Reasons are OpenCode's (`user`, `shutdown`, `superseded`, `inactivity`); asynchronous. |
| `SessionEnd` | `ctx.event.subscribe` `session.deleted` | Experimental; observe only; none | Fires on deletion, not archiving or other ways a session stops; asynchronous. |
| `Stop` | `ctx.session.hook("experimental.idle")` | Experimental; observe only; none | Does not run after interruption, failure or control-only work, and can run again after background work; no blocking API. |
| `ModelRequest` | `ctx.session.hook("model.request")` | Experimental; observe only; `provider/model` | Sees session, agent, kind and model only; request headers and base URL are not sent to hooks and cannot be modified in v1. |
| `ModelResolve` | `ctx.session.hook("experimental.model.resolve")` | Experimental; observe only; `provider/model` | Sees the model before resolution changes; cannot redirect it in v1. |

## Decisions

### Why approval follows a fingerprint instead of a hook id

Definitions are files a user, another tool or a sync can change. A stored id alone would let an edited command run without anyone approving the new command. Hashing every executable field makes any edit stale until Settings submits that hook again. Including `enabled` means toggling off then on still requires the Settings action that toggled it, so an external re-enable cannot run a previously disabled hook.

### Why project approvals live outside the repository

A checked-in `.openchamber/project.json` can be edited by anyone with repository write access. Storing its approvals under the machine's data directory keeps approval tied to this user and machine, and keying by canonical project directory keeps a renamed or copied project from inheriting approvals while a linked worktree continues to resolve to its owning project's hooks.

### Why the server runs commands instead of the plugin

The plugin only forwards events. Keeping definitions, approvals, cwd and execution in the server means the UI and plugin share one enforcement point, changes apply to the next callback without rewriting plugins or restarting OpenCode, and timeouts/process-tree kills use the same primitives as `../fs/exec-command.ts`. The plugin cannot accidentally run a hook definition the server considers unapproved or disabled.

### Why blocking prompt submission uses a thrown error

`ctx.session.hook("prompt")` transforms an owned prompt draft and has no typed rejection in the pinned OpenCode release. Throwing is the only way to stop admission, so it is treated as an experimental blocking convention and limited to prompts submitted through `session.prompt`; future OpenCode changes could alter how thrown hook errors surface. If a typed refusal arrives, it should replace the throw without changing the stdin contract.

### Why blocking callback failures fail closed

A blocking hook's purpose is to stop an action. Treating a timeout, non-2xx answer or unreachable callback as "no decision" would let the exact action the hook guards through whenever the server is slow, overloaded or broken. The plugin therefore throws for `UserPromptSubmit` and `PreToolUse` and denies `PermissionRequest` when a configured callback fails; an inactive bridge (no connection file or credentials) stays a no-op so OpenCode without OpenChamber running is unaffected. Server-side, the runner stops at an overall 840,000 ms budget and answers with a block/deny before the plugin's 900,000 ms timeout, so cancellation cannot cut off a pending blocking decision.

### Why observe-only callbacks are fire-and-forget

`PostToolUse`, lifecycle, model and idle events cannot change the outcome, so waiting on a user command would add latency to tool calls or every model request and could stall OpenCode if the server is slow. Only `UserPromptSubmit`, `PreToolUse` and `PermissionRequest` await the callback because their result affects the operation.

### Why not send model request headers to hooks

`model.request` events carry live provider headers, including credentials. Mirroring the full event would hand secrets to every hook command and its logs; v1 exposes only non-secret routing fields.
