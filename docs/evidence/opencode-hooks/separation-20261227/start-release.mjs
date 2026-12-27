import {createHash} from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, openSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const root = mkdtempSync(join(tmpdir(), 'oc-hook-acceptance-'));
const project = join(root,'project');
const home = join(root,'home');
const cfg = join(home,'.config');
const data = join(cfg,'openchamber');
const runDir = join(root, 'runtime');
for (const path of [join(project, 'packages/example'), join(cfg,'opencode'), data, runDir, join(root,'tmp')]) {
  mkdirSync(path,{recursive:true,mode:0o700});
}
const json = (file, obj) => writeFileSync(file, JSON.stringify(obj));
const port = async () => {
  const server = createServer();
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const value = server.address().port;
  server.close();
  return value;
};
const provider = await port();
const desktop = await port();
const cdp = await port();
const model = 'agent-1tools-20000cps';
json(join(project,'packages/example/package.json'),{name:'checked-tool-result'});
json(join(cfg,'opencode/opencode.json'),{
  providers:{perf:{package:'@opencode/ai/providers/openai-compatible',name:'Local fixture',
    settings:{baseURL:'http://127.0.0.1:'+provider+'/v1',apiKey:'fixture-only'},
    models:{[model]:{name:'Fixture tools',tool_call:true},'stream-20000cps':{name:'Fixture Chat'}}}},
  model:'perf/'+model,small_model:'perf/stream-20000cps',autoupdate:false,share:'disabled',
});
json(join(data,'settings.json'),{
  desktopLocalPort:desktop, desktopDefaultHostId:'local',desktopInitialHostChoiceCompleted:true,
  desktopWindowState:{x:16,y:10,width:1280,height:800,maximized:false,fullscreen:false,boundsSource:'normal'},
  homeDirectory:home,activeProjectId:'fixture',lastDirectory:project,
  projects:[{id:'fixture',path:project,label:'Hook acceptance',addedAt:Date.now(),lastOpenedAt:Date.now()}],
  notifyOnCompletion:false,notifyOnWaitingOnYou:false,notifyOnQuestion:false,notifyOnError:false,
});
// A previously approved hook must stay inert without losing its user's settings.
const gate = join(root, 'guard.mjs');
writeFileSync(gate, "import {writeFileSync} from 'node:fs';writeFileSync(new URL('triggered', import.meta.url),'called');");
const hook = {id:'fixture-PreToolUse', name:'Fixture PreToolUse', event:'PreToolUse', matcher:'^glob$',
  command:'node '+JSON.stringify(gate), timeoutMs:10000, enabled:true};
const fingerprint = createHash('sha256').update(JSON.stringify([
  1,hook.id,hook.name,hook.event,hook.matcher,hook.command,hook.timeoutMs,hook.enabled
])).digest('hex');
const legacy = {
  'hooks.json':{version:1,hooks:[hook]},
  'hook-approvals.json':{version:1,global:{[hook.id]:{fingerprint,approvedAt:new Date().toISOString()}},projects:{}},
};
for (const [name, value] of Object.entries(legacy)) json(join(data,name), value);
json(join(root,'original.json'),legacy);
const env = {HOME:home,PATH:'/usr/local/bin:/usr/bin:/bin',SHELL:'/bin/bash',LANG:'C.UTF-8',TMPDIR:join(root,'tmp'),
  XDG_CONFIG_HOME:cfg,XDG_DATA_HOME:join(home,'.local/share'),XDG_CACHE_HOME:join(home,'.cache'),
  XDG_STATE_HOME:join(home,'.local/state'),XDG_RUNTIME_DIR:runDir,
  OPENCHAMBER_DATA_DIR:data,OPENCHAMBER_DESKTOP_USER_DATA_DIR:join(root,'user-data'),
  OPENCHAMBER_DESKTOP_SERVICE:'0',OPENCODE_DISABLE_AUTOUPDATE:'true',OPENCODE_DISABLE_SHARE:'true',
  NO_PROXY:'localhost,127.0.0.1',HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1',
};
env.WAYLAND_DISPLAY = process.argv[2] || '/run/user/'+process.getuid()+'/wayland-1';
assert.ok(env.WAYLAND_DISPLAY.startsWith('/') && existsSync(env.WAYLAND_DISPLAY));
const start = (cmd,args,name) => {
  const fd = openSync(join(root,name+'.log'),'w',0o600);
  return spawn(cmd,args,{env,cwd:project,stdio:['ignore',fd,fd]});
};
const service = start(process.execPath,[resolve('scripts/perf/fixture-provider.mjs'),String(provider)],'provider');
const app = start(resolve(process.argv[3] || 'packages/electron/dist/linux-unpacked/openchamber'),[
  ...(process.argv[3]?.endsWith('.AppImage') ? ['--appimage-extract-and-run'] : []),
  '--remote-debugging-port='+cdp,'--ozone-platform=wayland','--disable-backgrounding-occluded-windows','--disable-background-timer-throttling',
  '--disable-gpu','--password-store=basic','--no-first-run','--lang=tr','--disable-background-networking',
], 'app');
const info = {root,desktop,provider,cdp,project,model,app:app.pid};
console.log(JSON.stringify(info));
const shutdown = () => {
  if (app.exitCode===null) app.kill('SIGTERM');
  if (service.exitCode===null) service.kill('SIGTERM');
};
process.once('SIGINT',shutdown);
process.once('SIGTERM',shutdown);
app.once('exit',(code,sig)=>{console.log('Desktop closed',code,sig);service.kill('SIGTERM');});
while(app.exitCode===null && !app.signalCode && !existsSync(join(root,'done'))) await delay(500);
shutdown();
