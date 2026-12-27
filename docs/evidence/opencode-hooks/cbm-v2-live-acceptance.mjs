import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const [modelContextSource, vendorSource, binary = "opencode", readerBackup, adapterSource, readerBackup2, vendorBackup] = process.argv.slice(2);
assert.ok(modelContextSource && vendorSource);
const root = await fs.mkdtemp(path.join(tmpdir(), "oc-cbm-live-fixture-"));
const home = path.join(root, "home"), configHome = path.join(root, "config"), contextDir = path.join(root, "adapter", "model-context"), project = path.join(root, "project"), pluginDir = path.join(configHome, "opencode", "plugins");
const graph = "[codebase-memory] Fixture lifecycle note.\nSelect the indexed fixture checkout.";
const movedGraph = "[codebase-memory] Moved lifecycle note.\nSelect the indexed moved fixture checkout.";
const moveText = "CBM-LIVE-MOVED-USER-PROMPT";
const firstFailureText = "CBM-LIVE-FIRST-FAILURE-PROMPT";
const nextPromptText = "CBM-LIVE-NEXT-PROMPT";
const recoveredNote = "[codebase-memory] Transient failure recovered on next prompt.";
const moved = path.join(root, "moved-project");
const guard = "GUARD-FIXTURE-RECOVERY", memory = "MEMORY-FIXTURE-RECOVERY", turnText = "CBM-LIVE-FIXTURE-USER-PROMPT";
let child, provider, log = "", toolCallSent = false;
const captures = [], errors = [];
const fixturePassword = randomBytes(24).toString("hex");
const method = (port, route, options = {}) => fetch(`http://127.0.0.1:${port}${route}`, { ...options, headers: { authorization: "Basic " + Buffer.from("opencode:" + fixturePassword).toString("base64"), "x-opencode-directory": encodeURIComponent(project), "content-type": "application/json", ...options.headers } });
const responseData = async (response) => {
  const result = await response.json().catch(() => void 0);
  if (!response.ok) throw Error(`Fixture API HTTP ${response.status}: ${JSON.stringify(result)?.slice(0, 500)}`);
  return result?.data ?? result;
};
const listen = (server) => new Promise((res, rej) => {
  server.once("error", rej);
  server.listen(0, "127.0.0.1", () => res(server.address().port));
});
const stop = (server) => new Promise((resolve) => {
  if (!server) return resolve();
  server.closeAllConnections?.();
  server.close(resolve);
});
const sse = (body, delta, reason = null) => `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: reason }] })}

`;
const count = (text, x) => text.split(x).length - 1;
try {
  await Promise.all([home, contextDir, project, moved, pluginDir].map((d) => fs.mkdir(d, { recursive: true, mode: 448 })));
  await fs.copyFile(modelContextSource, path.join(pluginDir, "model-context.js"));
  if (readerBackup) await fs.copyFile(readerBackup, path.join(pluginDir, ".model-context.js.cbm-context-backup-fixture"));
  if (readerBackup2) await fs.copyFile(readerBackup2, path.join(pluginDir, ".model-context.js.cbm-context-backup-fixture-second"));
  if (adapterSource) {
    await fs.copyFile(adapterSource, path.join(root, "adapter", "adapter.py"));
    await fs.writeFile(path.join(root, "adapter", "bootstrap.md"), "Fixture boot");
    const graphBin = path.join(home, ".local/bin/codebase-memory-mcp");
    await fs.mkdir(path.dirname(graphBin), { recursive: true });
    await fs.writeFile(graphBin, `#!/usr/bin/python3
import pathlib,json,sys
p=pathlib.Path.home()/'.fixture-graph-count'
count=int(p.read_text())+1 if p.exists() else 1
p.write_text(str(count))
if count==1: raise SystemExit(1)
print(json.dumps({'hookSpecificOutput':{'additionalContext':${JSON.stringify(recoveredNote)}}}))
`, { mode: 448 });
  }
  const originalImport = "from 'node:child_process'", vendor = await fs.readFile(vendorSource, "utf8");
  assert.ok(vendor.includes(originalImport));
  await fs.writeFile(path.join(pluginDir, "cbm-augment.ts"), vendor.replace(originalImport, "from '../fake-spawn.js'"));
  if (vendorBackup) await fs.copyFile(vendorBackup, path.join(pluginDir, ".cbm-augment.ts.cbm-v2-backup-fixture"));
  await fs.writeFile(path.join(configHome, "opencode", "fake-spawn.js"), `import {EventEmitter} from 'node:events'; export const spawn=()=>{const c=new EventEmitter();c.stdin=new EventEmitter();c.stdout=new EventEmitter();c.stdout.destroy=()=>{};c.kill=()=>{};c.stdin.end=(input)=>queueMicrotask(()=>{const p=JSON.parse(input);const note=p.hook_event_name==='SessionStart'?(String(p.cwd).includes('moved-project')?${JSON.stringify(movedGraph)}:${JSON.stringify(graph)}):'FIXTURE-COVERAGE';c.stdout.emit('data',Buffer.from(JSON.stringify({hookSpecificOutput:{additionalContext:note}})));c.emit('close',0);});return c;};`);
  await fs.writeFile(path.join(pluginDir, "fixture-tool.js"), `export default {id:'fixture-tool',async setup(ctx){await ctx.tool.transform((tools)=>tools.add({name:'fixture_context_tool',description:'Return static fixture value',input:{type:'object',properties:{},additionalProperties:false},options:{codemode:false},async execute(){return {content:'RAW-LOCAL-TOOL-FIXTURE'};}}));}};`);
  provider = createServer(async (req, res) => {
    try {
      let text = "";
      for await (const ch of req) text += ch;
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
        res.writeHead(404).end();
        return;
      }
      const b = JSON.parse(text);
      if (!b.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion", created: 1, model: b.model, choices: [{ index: 0, message: { role: "assistant", content: "Fixture title" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
        return;
      }
      const messages = JSON.stringify(b.messages ?? []), tools = (b.tools ?? []).map((t) => t.function?.name ?? t.name).filter(Boolean);
      if (messages.includes(turnText) || messages.includes(moveText) || messages.includes(firstFailureText) || messages.includes(nextPromptText)) captures.push({ phase: messages.includes(nextPromptText) ? "recovered" : messages.includes(firstFailureText) ? "transient-fail" : messages.includes(moveText) ? "moved" : "root", transient: count(messages, recoveredNote), graph: count(messages, graph.replaceAll("\n", "\\n")), movedGraph: count(messages, movedGraph.replaceAll("\n", "\\n")), guard: count(messages, guard), memory: count(messages, memory), tool: count(messages, "RAW-LOCAL-TOOL-FIXTURE"), fixtureTool: tools.includes("fixture_context_tool") });
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(sse(b, { role: "assistant", content: "" }));
      if ((messages.includes(turnText) || messages.includes(moveText)) && tools.includes("fixture_context_tool") && !toolCallSent) {
        toolCallSent = true;
        res.write(sse(b, { tool_calls: [{ index: 0, id: "call_fixture", type: "function", function: { name: "fixture_context_tool", arguments: "{}" } }] }));
        res.write(sse(b, {}, "tool_calls"));
      } else {
        res.write(sse(b, { content: "Fixture complete." }));
        res.write(sse(b, {}, "stop"));
      }
      res.end("data: [DONE]\n\n");
    } catch (error) {
      errors.push(error.name);
      res.writeHead(500).end();
    }
  });
  const providerPort = await listen(provider);
  await fs.writeFile(path.join(configHome, "opencode", "opencode.json"), JSON.stringify({ providers: { fixture: { name: "Fixture", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${providerPort}/v1`, apiKey: "fixture-unused" }, models: { local: { modelID: "local", name: "Fixture local", limit: { context: 32e3, output: 2e3 } } } } }, model: "fixture/local", small_model: "fixture/local", autoupdate: false, share: "disabled", permissions: [{ action: "*", resource: "*", effect: "deny" }, { action: "provider.use", resource: "*", effect: "allow" }, { action: "fixture_context_tool", resource: "*", effect: "allow" }] }));
  const reserve = createServer(), port = await listen(reserve);
  await stop(reserve);
  const env = { PATH: "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: configHome, XDG_DATA_HOME: path.join(home, ".local/share"), XDG_CACHE_HOME: path.join(root, "cache"), XDG_STATE_HOME: path.join(root, "state"), OPENCHAMBER_MODEL_CONTEXT_DIR: contextDir, OPENCODE_SERVER_PASSWORD: fixturePassword, OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_DISABLE_AUTOUPDATE: "true", OPENCODE_DISABLE_TELEMETRY: "true", HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", ALL_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost", http_proxy: "http://127.0.0.1:1", https_proxy: "http://127.0.0.1:1", no_proxy: "127.0.0.1,localhost" };
  child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], { env, cwd: project, stdio: ["ignore", "pipe", "pipe"], detached: true });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => {
    log = (log + chunk.toString()).slice(-1e4);
  });
  const until = Date.now() + 2e4;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw Error(`OpenCode fixture quit ${child.exitCode}`);
    try {
      if ((await method(port, "/api/info")).ok) break;
    } catch {
    }
    await delay(100);
  }
  assert.ok((await method(port, "/api/info")).ok, "OpenCode fixture ready");
  const session = await responseData(await method(port, "/api/session", { method: "POST", body: JSON.stringify({ title: "Fixture only", location: { directory: project }, model: { providerID: "fixture", id: "local" } }) }));
  assert.ok(session.id);
  const id = `msg_${(BigInt(Date.now()) * 4096n & 0xffffffffffffn).toString(16).padStart(12, "0")}${randomBytes(8).toString("hex").slice(0, 14)}`;
  const name = createHash("sha256").update(`${session.id}\0${id}`).digest("hex") + ".json";
  await fs.writeFile(path.join(contextDir, name), JSON.stringify({ sessionID: session.id, messageID: id, directory: project, contexts: [guard, graph, memory], graphContexts: [graph], createdAt: Date.now() }));
  await responseData(await method(port, `/api/session/${session.id}/prompt`, { method: "POST", body: JSON.stringify({ id, text: turnText }) }));
  const done = Date.now() + 25e3;
  while (Date.now() < done && captures.length < 2) await delay(100);
  const plugins = await responseData(await method(port, "/api/plugin"));
  const selected = plugins.filter((p) => p.id === "local.model-context" || String(p.source?.path ?? "").endsWith("/model-context.js"));
  const activeReader = selected.filter((p) => p.state?.status === "active" || p.state?.kind === "active");
  const vendorEntries = plugins.filter((p) => p.id === "codebase-memory-augment" || String(p.source?.path ?? "").endsWith("/cbm-augment.ts"));
  const activeVendor = vendorEntries.filter((p) => p.state?.status === "active" || p.state?.kind === "active");
  const backupListed = plugins.some((p) => /cbm-context-backup|cbm-v2-backup/.test(JSON.stringify(p.source ?? {})));
  console.log("plugin catalog counts", { modelContext: selected.length, activeReader: activeReader.length, vendorEntries: vendorEntries.length, activeVendor: activeVendor.length, backupListed });
  assert.equal(vendorEntries.length, 1, "one vendor plugin discovered");
  assert.equal(activeVendor.length, 1, "vendor repair registered");
  assert.equal(selected.length, 1, "only one model-context plugin");
  assert.equal(activeReader.length, 1, "reader is active");
  assert.equal(backupListed, false, "hidden backup not discovered");
  console.log("fixture capture counts", captures);
  assert.deepEqual(errors, []);
  assert.ok(captures.length >= 2, "expected initial and after-tool model requests");
  const first = captures[0], second = captures.find((c) => c.tool > 0);
  assert.equal(first.graph, 1, "first request graph once");
  assert.equal(first.guard, 1);
  assert.equal(first.memory, 1);
  assert.ok(second, "tool result returned");
  assert.equal(second.graph, 1, "tool result replaces duplicate bridge note");
  assert.equal(second.guard, 1);
  assert.equal(second.memory, 1);
  console.log("PASS: isolated OpenCode actual provider saw one lifecycle note per request, other hook context preserved.");
  const idleEnd = Date.now() + 8e3;
  while (Date.now() < idleEnd) {
    const active = await responseData(await method(port, "/api/session/active"));
    if (!active?.[session.id]) break;
    await delay(100);
  }
  await responseData(await method(port, `/api/session/${session.id}/move`, { method: "POST", body: JSON.stringify({ directory: moved }) }));
  const movedSession = await responseData(await method(port, `/api/session/${session.id}`, { headers: { "x-opencode-directory": encodeURIComponent(moved) } }));
  assert.equal(movedSession.location.directory, moved);
  const movedID = `msg_${(BigInt(Date.now()) * 4096n & 0xffffffffffffn).toString(16).padStart(12, "0")}${randomBytes(8).toString("hex").slice(0, 14)}`;
  const movedName = createHash("sha256").update(`${session.id}\0${movedID}`).digest("hex") + ".json";
  await fs.writeFile(path.join(contextDir, movedName), JSON.stringify({ sessionID: session.id, messageID: movedID, directory: moved, contexts: [guard, movedGraph, memory], graphContexts: [movedGraph], createdAt: Date.now() }));
  toolCallSent = false;
  await responseData(await method(port, `/api/session/${session.id}/prompt`, { method: "POST", headers: { "x-opencode-directory": encodeURIComponent(moved) }, body: JSON.stringify({ id: movedID, text: moveText }) }));
  const movedDone = Date.now() + 25e3;
  while (Date.now() < movedDone && captures.filter((c) => c.phase === "moved").length < 2) await delay(100);
  const movedCaptures = captures.filter((c) => c.phase === "moved");
  console.log("actual moved directory capture", movedCaptures);
  assert.ok(movedCaptures.length >= 1);
  assert.ok(movedCaptures.every((c) => c.movedGraph >= 1), "fresh-directory context reaches model");
  assert.ok(movedCaptures.every((c) => c.graph === 0 && c.movedGraph === 1), "only new directory graph note reaches actual moved model requests");
  console.log("PASS: actual moved model requests exclude old graph lifecycle while retaining fresh context and tool results.");
  const stored = await responseData(await method(port, `/api/session/${session.id}/message`, { headers: { "x-opencode-directory": encodeURIComponent(moved) } }));
  const persistedOld = count(JSON.stringify(stored), graph.replaceAll("\n", "\\n"));
  assert.ok(persistedOld >= 1, "stored native graph lifecycle remains intact");
  console.log("persisted history old lifecycle copies", persistedOld);
  if (adapterSource) {
    const transient = await responseData(await method(port, "/api/session", { method: "POST", body: JSON.stringify({ title: "Transient fixture", location: { directory: project }, model: { providerID: "fixture", id: "local" } }) }));
    toolCallSent = true;
    const submit = async (text) => {
      const msg = `msg_${(BigInt(Date.now()) * 4096n & 0xffffffffffffn).toString(16).padStart(12, "0")}${randomBytes(8).toString("hex").slice(0, 14)}`;
      const proc = spawn("/usr/bin/python3", ["-I", "-S", path.join(root, "adapter", "adapter.py"), "memory"], { env, cwd: project, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      proc.stdout.on("data", (c) => stdout += c);
      proc.stderr.resume();
      proc.stdin.end(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: transient.id, cwd: project, message_id: msg, prompt: text }));
      const exit = await new Promise((r) => proc.once("exit", r));
      assert.equal(exit, 0, "optional adapter failure must fail open");
      await responseData(await method(port, `/api/session/${transient.id}/prompt`, { method: "POST", body: JSON.stringify({ id: msg, text }) }));
      return stdout;
    };
    const warning = await submit(firstFailureText);
    assert.match(JSON.parse(warning).hookSpecificOutput.warning, /Optional graph hook failed/);
    const firstDeadline = Date.now() + 12e3;
    while (Date.now() < firstDeadline && !captures.some((c) => c.phase === "transient-fail")) await delay(100);
    await submit(nextPromptText);
    const nextDeadline = Date.now() + 12e3;
    while (Date.now() < nextDeadline && !captures.some((c) => c.phase === "recovered")) await delay(100);
    const failed = captures.find((c) => c.phase === "transient-fail"), recovered = captures.find((c) => c.phase === "recovered");
    console.log("actual adapter transient retry capture", { first: failed?.transient, second: recovered?.transient });
    assert.equal(failed?.transient, 0);
    assert.equal(recovered?.transient, 1);
    console.log("PASS: actual adapter fallback failure warning and next-prompt retry reached isolated provider as one graph context.");
  }
} catch (error) {
  console.error("fixture failure", error.message);
  console.error("isolated process log", log.replaceAll(root, "<fixture>").replace(/server password [^\n]+/gi, "server password [fixture redacted]").slice(-1800));
  process.exitCode = 1;
} finally {
  if (child?.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
    }
    await Promise.race([new Promise((r) => child.once("exit", r)), delay(1200)]);
    if (child.exitCode === null) try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
    }
  }
  await stop(provider);
  await fs.rm(root, { recursive: true, force: true });
}
