# Agent model configuration

2026-12-27 · Local verification

The agent files in `.opencode/agent` inherit model selection. The workflows in `.openchamber/workflows` and `.github/workflows` retain explicit caller choices. The summary bot honors the optional operator setting. The triage scripts retain independent review without requiring different model IDs.

| Check | Result |
|---|---|
| `python3 -B -m unittest discover -s .agents/skills/triage-prs/scripts -p 'test_*.py' -q` | Exit 0, 35 tests passed. |
| Workflow and role configuration | Parsed six workflow bodies, three YAML workflows and four agent headers. The shell steps passed `bash -n`. |
| Summary bot argument checks | No model flag for an empty setting. A supplied value is passed as a single argument, including whitespace and glob characters. |
| `git diff --check` | Exit 0. |
| `bun run check:changed -- --ratchet-only` | Failed in two paths outside this change, packages/web/server/lib/hooks/runner.ts and packages/ui/src/lib/i18n/messages/hook-consent.i18n.ts. The existing hook edits were preserved. |

No workflow was dispatched. Live provider selection and cost were outside the local checks.
