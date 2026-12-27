import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const pluginPath = process.argv[2];
assert.ok(pluginPath, "Pass the locally controlled model-context plugin source path");
const plugin = (await import(pathToFileURL(pluginPath).href)).default;

const tempDir = await fs.mkdtemp(path.join(tmpdir(), "model-context-test-"));
process.env.OPENCHAMBER_MODEL_CONTEXT_DIR = tempDir;

function hashName(sessionID, messageID) {
  return `${createHash("sha256").update(`${sessionID}\0${messageID}`, "utf8").digest("hex")}.json`;
}

async function writeContext(sessionID, messageID, directory, contexts, createdAt = Date.now(), graphContexts = undefined) {
  const file = path.join(tempDir, hashName(sessionID, messageID));
  await fs.writeFile(
    file,
    JSON.stringify({ sessionID, messageID, directory, contexts, graphContexts, createdAt }),
    "utf8",
  );
  return file;
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

const sessionDir = path.join(tempDir, "project-a");
const delivered = new Map();
const sessions = new Map([
  ["sess-a", { id: "sess-a", location: { directory: sessionDir } }],
  ["sess-b", { id: "sess-b", location: { directory: path.join(tempDir, "project-b") } }],
  ["sess-idless", { id: "sess-idless", location: { directory: sessionDir } }],
  ["sess-cancel", { id: "sess-cancel", location: { directory: sessionDir } }],
]);
const hooks = {};
const ctx = {
  location: { directory: sessionDir },
  session: {
    hook: async (name, handler) => {
      hooks[name] = handler;
    },
    get: async ({ sessionID }) => {
      const session = sessions.get(sessionID);
      if (!session) throw new Error("session not found");
      return session;
    },
    context: async ({ sessionID }) => delivered.get(sessionID) ?? [],
  },
};

function userEvent(sessionID, messageID, text = "ORIGINAL USER TEXT") {
  return {
    sessionID,
    messages: [
      { id: messageID, role: "user", content: [{ type: "text", text }] },
    ],
    system: [{ type: "text", text: "BASE_SYSTEM" }],
  };
}

try {
  await plugin.setup(ctx);
  assert.deepEqual(Object.keys(hooks), ["context", "compaction"], "model draft and compaction cleanup are registered");
  const contextHook = hooks.context;

  // Context joins the existing user message, avoiding adjacent user roles.
  delivered.set("sess-a", [{ id: "msg-a", type: "user", text: "A" }]);
  const fileA = await writeContext("sess-a", "msg-a", sessionDir, [
    "CTX_A",
    "CTX_A2",
    "CTX_A",
  ]);
  const eventA = userEvent("sess-a", "msg-a", "ORIGINAL A");
  const systemBefore = structuredClone(eventA.system);
  await contextHook(eventA);
  assert.deepEqual(eventA.system, systemBefore, "event.system is never changed");
  assert.equal(eventA.messages.length, 1, "no second user message is added");
  assert.equal(
    eventA.messages[0].content.at(-1).text,
    "CTX_A\n\nCTX_A2",
    "model-only context is appended as a text part on the existing user message",
  );
  assert.equal(eventA.messages[0].content[0].text, "ORIGINAL A", "original user text is preserved");
  assert.equal(await exists(fileA), true, "context file stays available for later model steps");

  // Repeat on the same event adds no duplicate; a fresh step/retry injects again.
  await contextHook(eventA);
  assert.equal(eventA.messages[0].content.length, 2, "repeat hook call adds nothing");
  const repeatA = userEvent("sess-a", "msg-a", "ORIGINAL A");
  await contextHook(repeatA);
  assert.equal(repeatA.messages.length, 1, "fresh request keeps one user message");
  assert.equal(repeatA.messages[0].content.at(-1).text, "CTX_A\n\nCTX_A2", "retry gets the context again");
  assert.deepEqual(repeatA.system, systemBefore, "repeat leaves system unchanged");

  // A then B: only the current last delivered user id is injected.
  delivered.set("sess-a", [{ id: "msg-a", type: "user", text: "A" }, { id: "msg-b", type: "user", text: "B" }]);
  const fileB = await writeContext("sess-a", "msg-b", sessionDir, ["CTX_B"]);
  const eventB = userEvent("sess-a", "msg-b", "ORIGINAL B");
  const eventBSystemBefore = structuredClone(eventB.system);
  await contextHook(eventB);
  assert.deepEqual(eventB.system, eventBSystemBefore, "B leaves system unchanged");
  assert.equal(eventB.messages.length, 1, "B keeps one user message");
  assert.deepEqual(eventB.messages[0].content.map((part) => part.text), ["ORIGINAL B", "CTX_B"], "B gets only B context");
  assert.equal(await exists(fileB), true, "B file stays available for later steps");
  assert.equal(await exists(fileA), true, "A file remains for its own steps until adapter cleanup");

  // No id in session.context: skip, do not scan files or use another turn.
  delivered.set("sess-idless", [{ type: "user", text: "no id" }]);
  const orphanFile = await writeContext("sess-idless", "msg-orphan", sessionDir, ["CTX_ORPHAN"]);
  const idless = userEvent("sess-idless", "msg-orphan", "ORIGINAL IDLESS");
  const idlessBefore = structuredClone(idless.messages);
  const idlessSystemBefore = structuredClone(idless.system);
  await contextHook(idless);
  assert.deepEqual(idless.messages, idlessBefore, "no-id turn adds no context");
  assert.deepEqual(idless.system, idlessSystemBefore, "no-id turn leaves system unchanged");
  assert.equal(await exists(orphanFile), true, "no-id turn leaves the file alone");

  // Cancellation: aborted request consumes nothing and restores the file.
  delivered.set("sess-cancel", [{ id: "msg-cancel", type: "user", text: "cancel" }]);
  const cancelFile = await writeContext("sess-cancel", "msg-cancel", sessionDir, ["CTX_CANCEL"]);
  const controller = new AbortController();
  controller.abort();
  const cancelled = { ...userEvent("sess-cancel", "msg-cancel", "ORIGINAL CANCEL"), signal: controller.signal };
  const cancelledBefore = structuredClone(cancelled.messages);
  const cancelledSystemBefore = structuredClone(cancelled.system);
  await contextHook(cancelled);
  assert.deepEqual(cancelled.messages, cancelledBefore, "cancelled request adds no context");
  assert.deepEqual(cancelled.system, cancelledSystemBefore, "cancelled request leaves system unchanged");
  assert.equal(await exists(cancelFile), true, "cancelled request leaves context file available");

  const retry = userEvent("sess-cancel", "msg-cancel", "ORIGINAL CANCEL");
  await contextHook(retry);
  assert.equal(retry.messages[0].content.at(-1).text, "CTX_CANCEL", "retry gets the context");
  assert.equal(await exists(cancelFile), true, "retry does not remove the context file");

  // The bridge provides the initial CBM note before the first completed tool.
  // If the vendor plugin later supplies the exact note in a tool result, the
  // next model draft still gets the other hook context, without both copies.
  const graph = "[codebase-memory] fixture graph lifecycle\nUse the fixture's indexed checkout.";
  const graphTurn = "msg-graph";
  delivered.set("sess-a", [{ id: graphTurn, type: "user", text: "graph" }]);
  await writeContext("sess-a", graphTurn, sessionDir, ["GUARD", graph, "MEMORY"], Date.now(), [graph]);
  const firstGraph = userEvent("sess-a", graphTurn);
  await contextHook(firstGraph);
  assert.equal(firstGraph.messages[0].content.at(-1).text, `GUARD\n\n${graph}\n\nMEMORY`);

  for (const output of [
    { type: "text", value: `native tool output\n${graph}\nread coverage note` },
    { type: "content", value: [{ type: "text", text: `tool output\n${graph}` }] },
    { type: "json", value: { content: [{ type: "text", text: graph }] } },
  ]) {
    const step = userEvent("sess-a", graphTurn);
    step.messages.push({ role: "tool", content: [{ type: "tool-result", toolCallId: "tool-1", toolName: "read", output }] });
    const outputBefore = structuredClone(step.messages[1]);
    await contextHook(step);
    assert.equal(step.messages[0].content.at(-1).text, "GUARD\n\nMEMORY");
    assert.deepEqual(step.messages[1], outputBefore, "native tool result remains intact");
    await contextHook(step);
    assert.equal(step.messages[0].content.length, 2, "repeated model draft does not duplicate remaining context");
  }

  // Optional vendor compatibility check: execute the installed plugin's real
  // V2 after-tool callback in an isolated copy, with only subprocess delivery
  // substituted. The installed plugin and its graph database are untouched.
  if (process.argv[3]) {
    await fs.mkdir(sessionDir);
    await fs.mkdir(sessions.get("sess-b").location.directory);
    const vendorSource = await fs.readFile(process.argv[3], "utf8");
    const originalImport = "from 'node:child_process'";
    assert.ok(vendorSource.includes(originalImport), "vendor fixture expects the package's subprocess import");
    const vendorFile = path.join(tempDir, "vendor-cbm.mjs");
    await fs.writeFile(vendorFile, vendorSource.replace(originalImport, "from './fake-spawn.mjs'"));
    await fs.writeFile(path.join(tempDir, "fake-spawn.mjs"), `
import { EventEmitter } from 'node:events';
export const spawn = () => {
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.destroy = () => {};
  child.kill = () => {};
  child.stdin.end = (input) => queueMicrotask(() => {
    const value = JSON.parse(input);
    globalThis.__cbmFixtureCalls?.push(value);
    const missing = globalThis.__cbmFixtureFailFirstLifecycle && value.hook_event_name === 'SessionStart';
    if (missing) globalThis.__cbmFixtureFailFirstLifecycle = false;
    const context = missing ? '' : value.hook_event_name === 'SessionStart'
      ? ${JSON.stringify(graph)} : 'Read coverage fixture';
    child.stdout.emit('data', Buffer.from(JSON.stringify({hookSpecificOutput:{additionalContext:context}})));
    child.emit('close', 0);
  });
  return child;
};
`);
    const vendor = (await import(pathToFileURL(vendorFile).href)).default;
    let afterTool;
    await vendor.setup({ session: ctx.session, tool: { hook: async (name, handler) => {
      assert.equal(name, "execute.after");
      afterTool = handler;
    } } });
    assert.equal(typeof afterTool, "function");
    const raw = { sessionID: "sess-a", status: "completed", tool: "read", input: { filePath: `${sessionDir}/fixture.ts` }, result: { content: [{ type: "text", text: "RAW_TOOL_RESULT" }] } };
    await afterTool(raw);
    assert.match(raw.result.content[0].text, /RAW_TOOL_RESULT/);
    assert.ok(raw.result.content[0].text.includes(graph));
    assert.match(raw.result.content[0].text, /Read coverage fixture/);
    const actualDraft = userEvent("sess-a", graphTurn);
    actualDraft.messages.push({ role: "tool", content: [{ type: "tool-result", toolName: "read", toolCallId: "raw-1", output: { type: "json", value: raw.result } }] });
    await contextHook(actualDraft);
    assert.equal(actualDraft.messages[0].content.at(-1).text, "GUARD\n\nMEMORY");
    assert.deepEqual(actualDraft.messages[1].content[0].output.value, raw.result);
    console.log("actual CBM plugin after-tool callback + model-context draft passed (isolated subprocess stand-in)");

    // A missing lifecycle must be retried on the next tool in the same location.
    globalThis.__cbmFixtureCalls = [];
    globalThis.__cbmFixtureFailFirstLifecycle = true;
    const freshResult = (tool = "read") => ({ sessionID: "sess-b", status: "completed", tool, input: tool === "read" ? { filePath: "fixture.ts" } : { pattern: "fixture" }, result: { content: [{ type: "text", text: "RAW" }] } });
    const missing = freshResult();
    await afterTool(missing);
    assert.ok(!missing.result.content[0].text.includes(graph));
    const retry = freshResult();
    await afterTool(retry);
    assert.ok(retry.result.content[0].text.includes(graph), "vendor retries a failed lifecycle");
    assert.equal(globalThis.__cbmFixtureCalls.filter(call => call.hook_event_name === "SessionStart").length, 2);
    const movedDirectory = path.join(tempDir, "project-b-moved");
    await fs.mkdir(movedDirectory);
    sessions.set("sess-b", { id: "sess-b", location: { directory: movedDirectory } });
    for (const tool of ["read", "grep", "glob"]) {
      await afterTool(freshResult(tool));
      const lookup = globalThis.__cbmFixtureCalls.at(-1);
      assert.equal(lookup.cwd, movedDirectory, `vendor follows the moved directory for ${tool}`);
      assert.equal(lookup.tool_name, { read: "Read", grep: "Grep", glob: "Glob" }[tool]);
    }
    assert.equal(globalThis.__cbmFixtureCalls.filter(call => call.hook_event_name === "SessionStart" && call.cwd === movedDirectory).length, 1);
    delete globalThis.__cbmFixtureCalls;
    delete globalThis.__cbmFixtureFailFirstLifecycle;
    console.log("CBM retry and moved session read/grep/glob passed");
  }

  // A similar or prior-turn result cannot suppress the current graph note.
  const similar = userEvent("sess-a", graphTurn);
  similar.messages.push({ role: "tool", content: [{ type: "text", text: `${graph} suffix` }] });
  await contextHook(similar);
  assert.equal(similar.messages[0].content.at(-1).text, `GUARD\n\n${graph}\n\nMEMORY`);
  const prior = userEvent("sess-a", graphTurn);
  prior.messages.unshift({ role: "tool", content: [{ type: "text", text: graph }] });
  await contextHook(prior);
  assert.equal(prior.messages[1].content.at(-1).text, `GUARD\n\n${graph}\n\nMEMORY`);

  // An unmarked context is never discarded merely because its text matches
  // a tool result. Old records and unrelated hook payloads remain compatible.
  await writeContext("sess-a", graphTurn, sessionDir, ["MEMORY"], Date.now(), [graph]);
  const unmarked = userEvent("sess-a", graphTurn);
  unmarked.messages.push({ role: "tool", content: [{ type: "text", text: "MEMORY" }] });
  await contextHook(unmarked);
  assert.equal(unmarked.messages[0].content.at(-1).text, "MEMORY");

  // The same session moved to another worktree must never receive graph
  // context resolved for its older directory.
  await writeContext("sess-a", graphTurn, sessionDir, [graph], Date.now(), [graph]);
  sessions.set("sess-a", { id: "sess-a", location: { directory: `${sessionDir}-moved` } });
  const moved = userEvent("sess-a", graphTurn);
  await contextHook(moved);
  assert.equal(moved.messages[0].content.length, 1);

  // A moved session can carry a historical tool result with the old graph
  // note. Prior same-session delivered records prove exactly which note is
  // stale; model drafts drop that full note, but never persisted tool history.
  const movingSession = "sess-moving";
  const oldDir = "/tmp/fixture-old-directory";
  const newDir = "/tmp/fixture-new-directory";
  const oldNote = "[codebase-memory] Old lifecycle\nOld checkout guidance.";
  const newNote = "[codebase-memory] New lifecycle\nNew checkout guidance.";
  const oldID = "msg-old";
  const newID = "msg-new";
  sessions.set(movingSession, { id: movingSession, location: { directory: newDir } });
  delivered.set(movingSession, [{ id: oldID, type: "user" }, { id: newID, type: "user" }]);
  const oldFile = await writeContext(movingSession, oldID, oldDir, [oldNote], Date.now(), [oldNote]);
  const newFile = await writeContext(movingSession, newID, newDir, ["OTHER", newNote], Date.now(), [newNote]);
  const originalOldResult = { role: "tool", content: [{ type: "tool-result", toolName: "read", toolCallId: "old-id", output: { type: "text", value: `FILE\nUNRELATED\n${oldNote}` } }] };
  const userWithOldText = { id: oldID, role: "user", content: [{ type: "text", text: `User discussion: ${oldNote}` }] };
  const movedDraft = userEvent(movingSession, newID);
  movedDraft.messages.unshift(userWithOldText, originalOldResult);
  movedDraft.messages.push({ role: "tool", content: [{ type: "text", text: `NEW TOOL\n${oldNote}\n${newNote}` }] });
  await contextHook(movedDraft);
  assert.equal(movedDraft.messages[0], userWithOldText, "user text is never rewritten");
  assert.equal(movedDraft.messages[1].content[0].toolCallId, "old-id");
  assert.equal(movedDraft.messages[1].content[0].output.value, "FILE\nUNRELATED");
  assert.ok(originalOldResult.content[0].output.value.includes(oldNote), "persisted input object is not mutated");
  assert.equal(movedDraft.messages[2].content.at(-1).text, "OTHER", "fresh tool result already provides new context");
  assert.equal(movedDraft.messages[3].content[0].text, `NEW TOOL\n${oldNote}\n${newNote}`, "current tool output is never stripped");
  assert.ok((await fs.readFile(oldFile, "utf8")).includes("Old lifecycle"), "record is unchanged");

  // Cleanup depends on the prior record and verified current directory, not
  // on success of the current callback. Compaction does not inject memory.
  await fs.rm(newFile);
  const missingCurrent = userEvent(movingSession, newID);
  missingCurrent.messages.unshift(userWithOldText, originalOldResult);
  await contextHook(missingCurrent);
  assert.equal(missingCurrent.messages[1].content[0].output.value, "FILE\nUNRELATED");
  assert.equal(missingCurrent.messages.at(-1).content.length, 1);
  await writeContext(movingSession, newID, newDir, [newNote], Date.now(), [newNote]);
  const compacting = userEvent(movingSession, newID);
  compacting.messages.unshift(userWithOldText, originalOldResult);
  await hooks.compaction(compacting);
  assert.equal(compacting.messages[1].content[0].output.value, "FILE\nUNRELATED");
  assert.equal(compacting.messages.at(-1).content.length, 1, "compaction does not inject current context");

  // Exact current-directory notes are preserved on a move back. A shared
  // note on old and new records is removed only in the proven old turn.
  await writeContext(movingSession, newID, newDir, [oldNote], Date.now(), [oldNote]);
  const shared = userEvent(movingSession, newID);
  shared.messages.unshift(userWithOldText, originalOldResult);
  shared.messages.push({ role: "tool", content: [{ type: "text", text: `CURRENT\n${oldNote}` }] });
  await contextHook(shared);
  assert.equal(shared.messages[1].content[0].output.value, "FILE\nUNRELATED");
  assert.equal(shared.messages.at(-1).content[0].text, `CURRENT\n${oldNote}`);
  sessions.set(movingSession, { id: movingSession, location: { directory: oldDir } });
  await writeContext(movingSession, newID, oldDir, [oldNote], Date.now(), [oldNote]);
  const movedBack = userEvent(movingSession, newID);
  movedBack.messages.unshift(userWithOldText, originalOldResult);
  await contextHook(movedBack);
  assert.equal(movedBack.messages[1], originalOldResult, "same-directory graph remains in history");

  // Without valid prior provenance the reader does not guess. An exact old
  // note suffix embedded in a longer line and expired records remain intact.
  sessions.set(movingSession, { id: movingSession, location: { directory: newDir } });
  await writeContext(movingSession, newID, newDir, [newNote], Date.now(), [newNote]);
  await writeContext(movingSession, oldID, oldDir, [oldNote], Date.now() - 3600000, [oldNote]);
  const expired = userEvent(movingSession, newID);
  expired.messages.unshift(userWithOldText, originalOldResult);
  await contextHook(expired);
  assert.equal(expired.messages[1], originalOldResult);
  await writeContext(movingSession, oldID, oldDir, [oldNote], Date.now(), [oldNote]);
  const partial = userEvent(movingSession, newID);
  partial.messages.unshift(userWithOldText, { role: "tool", content: [{ type: "text", text: `${oldNote} unrelated suffix` }] });
  await contextHook(partial);
  assert.equal(partial.messages[1].content[0].text, `${oldNote} unrelated suffix`);
  const legitimate = userEvent(movingSession, newID);
  legitimate.messages.unshift(userWithOldText, { role: "tool", content: [{ type: "text", text: `SOURCE\n${oldNote}\nPROPERTY` }] });
  legitimate.messages.push({ role: "tool", content: [{ type: "text", text: `CURRENT FILE\n${oldNote}` }] });
  await contextHook(legitimate);
  assert.equal(legitimate.messages[1].content[0].text, `SOURCE\n${oldNote}\nPROPERTY`, "matching interior file content remains");
  assert.equal(legitimate.messages.at(-1).content[0].text, `CURRENT FILE\n${oldNote}`, "even exact current suffix is preserved");
  const uncertain = userEvent(movingSession, newID);
  uncertain.messages.unshift({ role: "user", content: [{ type: "text", text: "idless prior" }] }, originalOldResult, { role: "user", content: [] });
  await contextHook(uncertain);
  assert.equal(uncertain.messages[1], originalOldResult, "uncertain prior alignment leaves tool output intact");
  delivered.set(movingSession, [{ id: oldID, type: "user", text: "Original historical prompt" }, { id: newID, type: "user", text: "A distinct current prompt" }]);
  const matched = userEvent(movingSession, newID, "A distinct current prompt");
  matched.messages.unshift({ role: "user", content: [{ type: "text", text: "Original historical prompt" }] }, originalOldResult);
  await contextHook(matched);
  assert.equal(matched.messages[1].content[0].output.value, "FILE\nUNRELATED", "unique exact delivered text proves idless historical turn");
  delivered.set(movingSession, [{ id: oldID, type: "user", text: "Same prompt repeated" }, { id: newID, type: "user", text: "Same prompt repeated" }]);
  const repeated = userEvent(movingSession, newID, "Same prompt repeated");
  repeated.messages.unshift({ role: "user", content: [{ type: "text", text: "Same prompt repeated" }] }, originalOldResult);
  await contextHook(repeated);
  assert.equal(repeated.messages[1], originalOldResult, "ambiguous duplicate prompt text is not provenance");
  const wrongIdentity = userEvent(movingSession, newID);
  wrongIdentity.messages.unshift(userWithOldText, originalOldResult);
  sessions.set(movingSession, { id: "foreign-session", location: { directory: newDir } });
  await contextHook(wrongIdentity);
  assert.equal(wrongIdentity.messages[1], originalOldResult, "authoritative identity mismatch disables cleanup");

  console.log("model-context plugin tests passed");
} finally {
  await fs.rm(tempDir, { recursive: true, force: true });
}
