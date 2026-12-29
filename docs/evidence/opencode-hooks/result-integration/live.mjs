// Run from an isolated built checkout with the producer staged in RESULT_FIXTURE_ROOT.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CdpClient, evaluateValue, findPageTarget, launchChrome, reservePort, resolveChrome, wait } from '../../../../scripts/perf/cdp.mjs';
import { startIsolatedServer } from '../../../../scripts/perf/isolated-server.mjs';
import { hasHookDiagnostic } from './model-input.mjs';

assert.ok(process.env.RESULT_FIXTURE_ROOT, 'Stage the adapter and wrapper in an isolated fixture directory');
const folder = resolve(process.env.RESULT_FIXTURE_ROOT);
const source = join(folder, 'producer/plugins/hindsight-wrapper');
const root = mkdtempSync(join(tmpdir(), 'oc-results-'));
const project = join(root, 'project');
const state = join(root, 'state');
const home = join(state, 'home');
const plugins = join(home, '.config/opencode/plugins');
const adapter = join(home, '.config/openchamber/hooks-adapter');
const helper = join(home, '.local/share/hindsight');
const checks = join(plugins, 'hindsight-checks');
const receipt = join(home, '.local/state/hindsight/usage-checks');
const proof = join(root, 'events');
const events = () => existsSync(proof) ? readFileSync(proof, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const drafts = [];
let leaked = false;
const operations = [];
const until = async (label, check) => {
  const deadline = Date.now() + 27000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(120);
  }
  throw Error('Timed out: ' + label);
};
const provider = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  if (req.url.startsWith('/session-memory/v1/')) {
    const op = req.url.split('/').at(-1);
    if (op !== 'status') operations.push(op);
    res.setHeader('x-hindsight-session-memory', 'no-llm-v1');
    res.end(JSON.stringify(op === 'status' ? { status:'healthy', database:'connected' } :
      op === 'recall' ? { results:[] } : { success:true, async:false, items_count:1, bank_id:decodeURIComponent(req.url.split('/').at(-2)) }));
    return;
  }
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  const { messages, model, tools } = JSON.parse(body);
  leaked ||= hasHookDiagnostic(JSON.stringify(messages));
  let action;
  if (tools?.length) {
    const index = drafts.length;
    drafts.push({
      check: tools.some(t => t.function.name === 'hindsight_check'),
      repair: messages.some(m => m.role === 'user' && JSON.stringify(m).includes('Hindsight denetimi eksik:')),
    });
    if (index > 6) return res.writeHead(400).end();
    if (index === 1) {
      action = { name:'execute', arguments:JSON.stringify({
        code:`await tools.hindsight.hindsight_recall({project_dir:${JSON.stringify(project)},query:"fixture"}); return "ok"`,
      }) };
    }
    if (index === 2) action = { name:'hindsight_check', arguments:JSON.stringify({docs:'current',skip:'no_change'}) };
    if (index === 4) action = { name:'execute', arguments:JSON.stringify({
      code:`const project_dir=${JSON.stringify(project)}; await tools.hindsight.hindsight_recall({project_dir,query:"fixture"}); await tools.hindsight.hindsight_retain({project_dir,key:"hook-result-notices",summary:"TEST_MARKER"}); return "ok"`,
    }) };
    if (index === 5) action = { name:'hindsight_check', arguments:JSON.stringify({docs:'updated',show_topic:true}) };
  }
  res.writeHead(200, { 'Content-Type':'text/event-stream' });
  const frame = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
    object:'chat.completion.chunk',id:'chatcmpl-local',model,created:0,choices:[{index:0,delta,finish_reason}],
  })}\n\n`);
  frame({role:'assistant', content:''});
  if (action) frame({tool_calls:[{index:0,id:`call_${drafts.length}`,type:'function',function:action}]});
  else frame({content:'Tamamlandı.'});
  frame({}, action ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
});
let app, chrome, client;
let meta;
try {
  for (const path of [adapter,checks,helper,join(home,'.codex/hooks')]) mkdirSync(path,{recursive:true});
  copyFileSync(join(folder,'adapter.py'),join(adapter,'adapter.py'));
  copyFileSync(join(folder,'model-context.js'),join(plugins,'model-context.js'));
  copyFileSync(join(folder,'producer/hooks/question-gate/question_gate.py'),join(home,'.codex/hooks/question_gate.py'));
  for (const name of ['usage-checks.mjs','usage-policy.mjs','session-start.mjs']) {
    copyFileSync(join(source,name),join(checks,name==='usage-checks.mjs'?'index.js':name));
  }
  for (const name of ['codex-hook.mjs','session-start.mjs','instructions.mjs']) copyFileSync(join(source,name),join(helper,name));
  writeFileSync(join(helper,'new-sessions-since.txt'),'1');
  writeFileSync(join(root,'record.mjs'),`
    import { spawnSync } from 'node:child_process';
    import { appendFileSync,readFileSync } from 'node:fs';
    import { createHash } from 'node:crypto';
    const input=readFileSync(0,'utf8');
    const {hook_event_name:phase,message_id:mid,session_id:sid}=JSON.parse(input);
    const group=process.argv[2];
    const proc=spawnSync('/usr/bin/python3',['-IBS',${JSON.stringify(join(adapter,'adapter.py'))},group],{input,encoding:'utf8',timeout:8000});
    const info=JSON.parse(proc.stdout || '{}').hookSpecificOutput;
    const notice=info?.notice;
    const key=mid ? createHash('sha256').update(sid+'|'+mid).digest('hex') : '';
    appendFileSync(${JSON.stringify(proof)},JSON.stringify({phase,group,key,code:notice?.code??'none',warn:!!info?.warning})+'\\n');
    process.stdout.write(proc.stdout);
    process.exitCode=proc.status ?? 1;
  `);
  await new Promise(done => provider.listen(0,'127.0.0.1',done));
  const fixturePort = provider.address().port;
  const host = `http://127.0.0.1:${fixturePort}`;
  const config = {
    providers:{perf:{package:'@opencode/ai/providers/openai-compatible',name:'Local fixture',
      models:{solo:{name:'Fixture',tool_call:true}},settings:{baseURL:`${host}/v1`,apiKey:'fixture-only'}}},
    model:'perf/solo',small_model:'perf/solo',autoupdate:false,share:'disabled',
    mcp:{servers:{hindsight:{type:'local',command:[process.execPath,join(source,'mcp-server.mjs')],
      environment:{HINDSIGHT_APPROVED_DIRS:project,HINDSIGHT_HEALTH_URL:`${host}/health`}}}},
  };
  app = await startIsolatedServer({repo:process.cwd(),dist:resolve('packages/web/dist'),state,project,port:await reservePort(),
    fixturePort,opencodeBinary:null,logFile:join(root,'server.log'),env:{
      OPENCHAMBER_BUNDLED_OPENCODE_SERVER_DIR:resolve('packages/web/build/opencode-server'),
      OPENCODE_CONFIG_CONTENT:JSON.stringify(config),SHELL:'/bin/bash',OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',
      HINDSIGHT_APPROVED_DIRS:project,HINDSIGHT_HEALTH_URL:`${host}/health`,
      NO_PROXY:'localhost,127.0.0.1',HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1',
    }});
  const api = async (path,body,method=body?'POST':'GET') => {
    const response=await fetch(app.url+path,{method,body:JSON.stringify(body),signal:AbortSignal.timeout(30000),
      headers:{'content-type':'application/json','x-opencode-directory':project}});
    assert.ok(response.ok,`${method} ${path.split('/')[2]} ${response.status}`);
    const text=await response.text();
    return text?JSON.parse(text):null;
  };
  await until('OpenCode',async ()=>(await api('/health')).isOpenCodeReady);
  assert.equal((await api('/api/hooks')).global.hooks.length,0);
  const hooks=[['hindsight','SessionStart'],['hindsight','UserPromptSubmit'],['hindsight','Stop'],['question','Stop'],['memory','Stop']]
    .map(([group,event])=>({id:group+'-'+event,name:{hindsight:'Hindsight',question:'Soru',memory:'Bellek'}[group],event,
      command:`node ${JSON.stringify(join(root,'record.mjs'))} ${group}`,enabled:true,timeoutMs:10000,matcher:''}));
  const saved=await api('/api/hooks',{hooks,approveIds:hooks.map(h=>h.id)},'PUT');
  assert.equal(saved.global.hooks.filter(h=>h.approved).length,hooks.length);
  const {sessionId:id}=await api('/api/openchamber/sessions',{directory:project,title:'Bellek denetimi',providerID:'perf',modelID:'solo'});
  const metadata=async ()=>(await api(`/api/openchamber/sessions/${id}/metadata?directory=${encodeURIComponent(project)}`)).metadata;
  const snapshot=async ()=>(await metadata())?.openchamberHookStop;
  const send=async () => api(`/api/session/${id}/prompt`,{text:'Denetimi tamamla.',model:{providerID:'perf',id:'solo'}});
  assert.ok((await metadata())?.openchamber);
  await send();
  await until('second Stop',()=>events().filter(e=>e.phase==='Stop'&&e.group==='hindsight').length>=2);
  meta=await until('updated result summary',async ()=>{
    const latest=await snapshot();
    return latest?.outcomes?.some(o=>o.notice?.code==='usage') && latest;
  });
  const turns=events().filter(e=>e.group==='hindsight'&&e.phase!=='SessionStart');
  assert.ok(turns[0].key && turns.every(e=>e.key===turns[0].key));
  assert.deepEqual(turns.map(e=>e.code),['published','checking','usage']);
  console.log('PASS accepted prompt, first Stop and retry Stop used one message ID; published → checking → usage');
  assert.equal(meta.count,3);
  assert.equal(meta.status,'ok');
  assert.deepEqual(meta.outcomes.map(o=>o.notice?.code),['usage','question_clear','no_auto_save']);
  assert.deepEqual(meta.outcomes[0].notice,{version:1,component:'hindsight',code:'usage',recall:'late',docs:'current',memory:'no_change'});
  assert.ok(!/hookSpecificOutput|command|stdout|prompt|reason|record.mjs|query|Denetimi tamamla/.test(JSON.stringify(meta)));
  assert.deepEqual(operations,['recall']);
  assert.deepEqual((await api(`/api/session/${id}/inbox`)).data,[]);
  const files=readdirSync(receipt);
  assert.equal(files.length,1);
  const report=JSON.parse(readFileSync(join(receipt,files[0]),'utf8'));
  assert.deepEqual([report.status,report.retry,report.recall,report.docs,report.memory],['late',true,'late','current','no_change']);
  console.log('PASS usage matches the private receipt, one local recall, no retain, no raw fields, empty inbox');
  const port=await reservePort();
  chrome=launchChrome({chrome:resolveChrome(),port,headless:true,profileDir:join(root,'chrome')});
  client=new CdpClient((await findPageTarget(port)).webSocketDebuggerUrl);
  await client.connect();
  const evaluate=expr=>evaluateValue(client,expr);
  await client.send('Page.enable');
  await client.send('Emulation.setDeviceMetricsOverride',{width:1180,height:820,deviceScaleFactor:1,mobile:false});
  await client.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('openchamber.i18n.v1',JSON.stringify({locale:'tr'}))`});
  await client.send('Page.navigate',{url:`${app.url}/?session=${encodeURIComponent(id)}`});
  const card=`document.querySelector('[data-stop-notice]')`;
  const toggle=`${card}?.querySelector('[role="button"][aria-expanded]')`;
  const checkToggle = async (title, expanded) => {
    const action = expanded ? 'Kanca sonuçlarını gizle' : 'Kanca sonuçlarını göster';
    assert.equal(await evaluate(`${toggle}?.getAttribute('aria-expanded')`), String(expanded));
    assert.equal(await evaluate(`${toggle}?.getAttribute('aria-label')`), `${title}. ${action}`);
  };
  const capture = async name => {
    await evaluate(`Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
    await until('visible title and disclosure after scrolling',()=>evaluate(`(async()=>{
      const card = ${card};
      if (!card?.querySelector('details:not([open])')) return false;
      card.scrollIntoView({block:'center',behavior:'instant'});
      await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)));
      const visible = element => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + 30,rect.top + rect.height/2);
        return element.contains(hit);
      };
      return visible(card.querySelector('[aria-expanded=true]')) && visible(card.querySelector('summary'));
    })()`));
    const clip=await evaluate(`(()=>{const r=${card}.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`);
    assert.ok(clip.height>100 && clip.width>200);
    const {data}=await client.send('Page.captureScreenshot',{format:'png',clip});
    writeFileSync(join(folder,`frames/${name}.png`),Buffer.from(data,'base64'));
  };
  await until('Turkish Stop card',()=>evaluate(`${card}?.innerText.includes('Kaydedilecek yeni bilgi yok')`));
  assert.equal(await evaluate(`document.querySelectorAll('[data-stop-notice]').length`),1);
  await checkToggle('Kaydedilecek yeni bilgi yok', false);
  await evaluate(`${toggle}.click()`);
  const details=await until('expanded result',()=>evaluate(`${card}?.querySelector('details:not([open])') && ${card}.innerText`));
  await checkToggle('Kaydedilecek yeni bilgi yok', true);
  for (const phrase of ['Bellek görev başladıktan sonra arandı','Ajana göre belgeler zaten günceldi','Bekleyen soru yok','Yanıt sonunda otomatik kayıt yapılmadı']) assert.ok(details.includes(phrase),phrase);
  assert.ok(!/hookSpecificOutput|Stop|PRIVATE_REASON|record.mjs|Denetimi tamamla|hindsight_recall|stdout|exit code/.test(details));
  await capture('live-stop');
  await client.send('Page.reload');
  await until('card restored',()=>evaluate(`${card}?.innerText.includes('Kaydedilecek yeni bilgi yok')`));
  assert.ok(!leaked && drafts.every(d=>d.check));
  assert.equal(drafts.length,4);
  assert.ok(drafts.some(d=>d.repair));
  assert.equal(events().filter(e=>e.phase==='Stop').length,6);
  console.log('PASS one Turkish Stop card, three localized outcomes, technical details collapsed, reload, exactly four fixture steps, no notice in model input');
  await send();
  const savedResult=await until('second real prompt and public topic',async ()=>{
    const latest=await snapshot();
    return latest?.at>meta.at && latest?.outcomes?.some(o=>o.notice?.code==='usage') && latest;
  });
  assert.deepEqual(savedResult.outcomes[0].notice,{version:1,component:'hindsight',code:'usage',recall:'start',docs:'updated',memory:'retained',topic:'hook-result-notices'});
  const next=events().filter(e=>e.group==='hindsight'&&e.phase!=='SessionStart').slice(turns.length);
  assert.deepEqual(next.map(e=>e.code),['published','usage']);
  assert.ok(next[0].key&&next[0].key!==turns[0].key&&next[0].key===next[1].key);
  assert.deepEqual(operations,['recall','recall','retain']);
  assert.deepEqual((await api(`/api/session/${id}/inbox`)).data,[]);
  const history=(await api(`/api/session/${id}/message`)).data;
  const archived=history.map(m=>m.metadata?.hookNotice).filter(n=>n?.event==='Stop');
  assert.equal(archived.length,1);
  assert.equal(archived[0].outcomes[0].notice?.memory,'no_change');
  assert.ok(!/hookSpecificOutput|command|stdout|prompt|reason|record.mjs|query|Denetimi tamamla|TEST_MARKER/.test(JSON.stringify([savedResult,...archived])));
  assert.ok(!leaked && drafts.every(d=>d.check));
  assert.equal(drafts.length,7);
  await until('second Turkish Stop card',()=>evaluate(`${card}?.innerText.includes('Belleğe kaydedildi: hook-result-notices')`));
  assert.equal(await evaluate(`document.querySelectorAll('[data-stop-notice]').length`),1);
  await checkToggle('Belleğe kaydedildi: hook-result-notices', false);
  await evaluate(`${toggle}.click()`);
  const retained=await until('saved topic',()=>evaluate(`${card}?.querySelector('details:not([open])') && ${card}.innerText`));
  await checkToggle('Belleğe kaydedildi: hook-result-notices', true);
  assert.ok(retained.includes('Bellek görev başında arandı') && retained.includes('Ajana göre belgeler güncellendi'));
  assert.ok(!/TEST_MARKER|record.mjs|Denetimi tamamla|stdout|hindsight_retain|exit code/.test(retained));
  await capture('saved-stop');
  console.log('PASS new user ID, one archived previous result, one live saved topic, confirmed local fixture reply, no raw summary in hook records');
  await client.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await client.send('Emulation.setTouchEmulationEnabled',{enabled:true});
  const loaded=client.once('Page.loadEventFired');
  await client.send('Page.navigate',{url:`${app.url}/mobile.html?session=${encodeURIComponent(id)}`});
  await loaded;
  const point=await until('mobile notice ready for touch',()=>evaluate(`(()=>{
    const b=${toggle};
    if (!b || !b.innerText.includes('Belleğe kaydedildi: hook-result-notices')) return false;
    b.scrollIntoView({block:'center',behavior:'instant'});
    const r=b.getBoundingClientRect(), x=r.left+36, y=r.top+r.height/2;
    return b.contains(document.elementFromPoint(x,y)) ? {x,y} : false;
  })()`));
  await checkToggle('Belleğe kaydedildi: hook-result-notices', false);
  await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
  await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  const mobile=await until('mobile result details',()=>evaluate(`${card}?.querySelector('details:not([open])') && ${card}.innerText`));
  await checkToggle('Belleğe kaydedildi: hook-result-notices', true);
  assert.equal(mobile,retained);
  assert.equal(await evaluate(`${card}.scrollWidth<=${card}.clientWidth`),true);
  await capture('mobile-stop');
  assert.equal(drafts.length,7);
  assert.equal(leaked,false);
  console.log('PASS Turkish result at 390 px in hosted mobile opens by touch, same details, no horizontal overflow');
} catch(error) {
  const items=events();
  console.error('Events:',items.map(e=>[e.group,e.phase,e.code,!!e.key,e.warn]));
  console.error('Provider:',drafts,operations);
  console.error('Local report:',existsSync(receipt)&&readdirSync(receipt).length);
  if (client) console.error('Browser:',await evaluateValue(client,`[document.documentElement.lang,document.querySelectorAll('[data-stop-notice]').length,document.querySelector('[data-stop-notice]')?.innerText.slice(0,130)]`));
  throw error;
} finally {
  client?.close();
  chrome?.kill();
  await app?.stop();
  provider.close();
  rmSync(root,{recursive:true,force:true,maxRetries:5});
}
