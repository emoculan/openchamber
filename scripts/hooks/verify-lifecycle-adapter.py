"""Exercise a trusted OpenChamber adapter with synthetic question and graph helpers."""

import json
import subprocess
import sys
import tempfile
from pathlib import Path


def verify(source: Path, home: Path) -> None:
    adapter = home / "adapter.py"
    adapter.write_bytes(source.read_bytes())
    helper = home / ".codex/hooks/question_gate.py"
    helper.parent.mkdir(parents=True)
    helper.write_text("""\
import json, sys
event = json.load(sys.stdin)
assert sys.argv[1:] == ["stop"]
assert set(event) == {"session_id", "cwd", "hook_event_name"}
if event["session_id"] == "pending":
    print(json.dumps({"decision": "block", "reason": "PRIVATE"}))
if event["session_id"] == "exit":
    print("PRIVATE")
    sys.exit(2)
if event["session_id"] == "failed":
    sys.exit(1)
""")

    def run(group: str, session: str, **fields) -> dict:
        payload = {
            "hook_event_name": "Stop", "session_id": session, "directory": str(home),
            "last_assistant_message": "PRIVATE", "background": [{"command": "PRIVATE"}],
            **fields,
        }
        result = subprocess.run(
            [sys.executable, "-I", "-S", adapter, group], cwd=home, env={"HOME": str(home)},
            input=json.dumps(payload), text=True, capture_output=True, check=True, timeout=10,
        )
        assert "PRIVATE" not in result.stdout + result.stderr
        return json.loads(result.stdout or "{}")

    skipped = {"hookSpecificOutput": {"skipped": True}}
    for group in ("memory", "hindsight"):
        assert run(group, "pending") == skipped, group
    assert run("question", "pending") == {"decision": "block"}
    assert run("question", "empty") == skipped
    assert json.loads((home / "runs.jsonl").read_text().splitlines()[-1])["status"] == "skipped"
    assert run("question", "exit") == {"decision": "block"}
    assert run("question", "failed")["hookSpecificOutput"]["warning"]
    assert not (home / "state").exists()
    graph = home / ".local/bin/codebase-memory-mcp"
    graph.parent.mkdir(parents=True)
    graph.write_text("""#!/usr/bin/python3 -I
import json, sys
event = json.load(sys.stdin)
assert event['hook_event_name'] == 'SubagentStart'
assert event['parent_id'] == 'parent'
assert 'last_assistant_message' not in event and 'background' not in event
print(json.dumps({'hookSpecificOutput': {'additionalContext': 'child policy'}}))
""")
    graph.chmod(0o700)
    assert run("child", "child", hook_event_name="SubagentStart", parent_id="parent") == {
        "hookSpecificOutput": {"hookEventName": "SubagentStart", "additionalContext": "child policy"}
    }
    state, = (home / "state").glob("*/state.json")
    assert json.loads(state.read_text()) == {"child": True, "graphPublished": True}
    assert run("memory", "child", hook_event_name="UserPromptSubmit", message_id="msg", prompt="Next turn") == {}
    assert not list((home / "model-context").glob("*.json"))
    assert run("child", "unrelated", hook_event_name="SubagentStart")["hookSpecificOutput"]["warning"]
    assert run("child", "self", hook_event_name="SubagentStart", parent_id=" self ")["hookSpecificOutput"]["warning"]
    assert "PRIVATE" not in (home / "runs.jsonl").read_text()
    print("Passed: memory skips, pending and empty questions, helper failure, child context, missing parent, private fields.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        verify(Path(sys.argv[1]), Path(directory))
