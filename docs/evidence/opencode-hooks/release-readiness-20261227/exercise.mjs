import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const {root,project,desktop,cdp,model} = JSON.parse(readFileSync(process.argv[2],'utf8').split('\n')[0]);
const base = 'http://127.0.0.1:'+desktop;
const api = async (path, data, method=data?'POST':'GET') => {
  const r=await fetch(base+path,{method,headers:{'content-type':'application/json','x-opencode-directory':project},
    body: data ? JSON.stringify(data):undefined,signal:AbortSignal.timeout(30000)});
  const body=await r.text();
  if (!r.ok) throw Error(method+' '+path+' '+r.status+' '+body.slice(0,130));
  return body?JSON.parse(body):null;
};
const until=async (label,read,timeout=35000)=>{
 const end=Date.now()+timeout;
 do { const value=await read(); if(value)return value;await delay(200); }while(Date.now()<end);
 throw Error('No '+label);
};
const page=await until('fixture page',async()=>{
  const p=await (await fetch('http://127.0.0.1:'+cdp+'/json/list')).json();
  return p.find(a=>a.type==='page' && a.url.startsWith('openchamber-ui://'));
});
const socket=new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=no});
let seq=0;
const calls=new Map();
socket.onmessage=e=>{
  const {id,result,error}=JSON.parse(e.data);
  const pending=calls.get(id);
  if(!pending)return;
  calls.delete(id);
  if(error) pending.no(Error(error.message));else pending.ok(result);
};
const send=(method,params={})=>new Promise((ok,no)=>{
  const id=++seq;calls.set(id,{ok,no});socket.send(JSON.stringify({id,method,params}));
});
const evaluate=async expression=>{
 const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
 if(exceptionDetails)throw Error(exceptionDetails.text);
 return result.value;
};
const visible=()=>evaluate('document.body.innerText');
const capture=async label=>writeFileSync(join(root,label+'.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'));
const click=async label=>{
 const point=await until('button '+label,()=>evaluate('(()=>{const el=[...document.querySelectorAll("button,[role=button],a,span,div")].reverse().find(e=>e.checkVisibility() && e.innerText?.trim()==='+JSON.stringify(label)+' && !e.closest("button:disabled"));if(!el)return;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()'));
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
 for(const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...point});
};
try {
assert.equal(project,join(root,'project'));
const settings=await api('/api/config/settings');
assert.ok(JSON.stringify(settings).includes(JSON.stringify(project)));
const hooks=(await api('/api/hooks')).global.hooks;
assert.ok(hooks.every(h=>h.id.startsWith('fixture-')));
const gate=join(root,'guard.mjs');
writeFileSync(gate,[
 "import {appendFileSync,readFileSync} from 'node:fs';",
 "const event=JSON.parse(readFileSync(0,'utf8'));",
 "appendFileSync(new URL('./calls.log',import.meta.url),JSON.stringify({event:event.hook_event_name,tool:event.tool_name,pattern:event.tool_input?.pattern})+'\\n');",
 "if(event.hook_event_name==='PreToolUse') console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:'ask',permissionDecisionReason:'Check the file pattern',lockInput:true}}));",
].join('\n'));
const definitions=['PreToolUse','PostToolUse'].map(event=>({event,id:'fixture-'+event,name:'Fixture '+event,
 matcher:'^glob$',command:'node '+JSON.stringify(gate),enabled:true,timeoutMs:10000}));
const save=await api('/api/hooks',{hooks:definitions,approveIds:definitions.map(d=>d.id)},'PUT');
assert.equal(save.global.hooks.filter(h=>h.enabled && h.approved).length,2);
console.log('PASS isolated project and two fingerprint approvals');
const create=async title=>{
 const {sessionId}=await api('/api/openchamber/sessions',{directory:project,title,providerID:'perf',modelID:model});
 assert.ok(sessionId);
 const response=await api('/api/session/'+sessionId+'/prompt',{text:title,model:{providerID:'perf',id:model}});
 return sessionId;
};
const messages=id=>api('/api/session/'+id+'/message?directory='+encodeURIComponent(project));

const calls=()=>readFileSync(join(root,'calls.log'),'utf8').trim().split('\n').map(v=>JSON.parse(v));
const frames=async (count=5)=>{
  for(let n=0;n<count;n++){
    await send('Page.captureScreenshot',{format:'jpeg',quality:15});
    await delay(55);
  }
};
const forms=async id=>(await api('/api/session/'+id+'/form')).data;
const tools=async id=>(await messages(id)).data.flatMap(m=>m.parts??m.content??[]).filter(v=>v.type==='tool');
const formFor=async(id,exclude)=>until('pending form',async()=>(await forms(id)).find(f=>f.id!==exclude));
const open=async title=>{
 const id=await create(title);
 const form=await formFor(id);
 assert.equal(form.metadata.kind,'openchamber.hook-consent');
 assert.equal(form.metadata.tool,'glob');
 assert.equal(form.sessionID,id);
 await until('localized approval notification',async()=>{
   const text=await visible();
   return text.includes('Onay gerekli') && text.includes('glob için onay istiyorum.') && !text.includes('Approval required: glob');
 });
 console.log('PASS localized notification for a new pending request');
 await frames(5);
 await until('localized approval options',async()=>{
   if ((await visible()).includes('Bu seferlik izin ver')) return true;
   await click(title);
   await delay(650);
   await frames(5);
   return (await visible()).includes('Bu seferlik izin ver');
 });
 await frames(7);
 const view=await visible();
 for (const label of ['Onay gerekli','glob için onay istiyorum. (2 dakika)','Reddet','Bu seferlik izin ver','packages/*/package.json','Check the file pattern',project]) {
   assert.ok(view.includes(label),'Missing form label or input');
 }
 assert.ok(!view.includes('Her zaman izin ver'));
 assert.ok(!view.includes('Bu oturumda izin ver'));
 console.log('PASS Turkish input, reason, directory and one-time choices');
 return {id,form};
};
const decide=async label=>{
 await click(label);
 await frames(3);
 await click('Gönder');
 await delay(700);
 await frames(8);
};
const label='Tek seferlik araç onayı';
const {id,form}=await open(label);
assert.equal(calls().length,1);
assert.equal((await tools(id))[0].state.status,'running');
await capture('pending');
await decide('Reddet');
await until('blocked first tool',async()=>(await tools(id)).some(v=>v.state.status==='error'&&v.state.error?.message==='Check the file pattern'));
assert.ok((await messages(id)).data.some(m=>m.metadata?.hookNotice?.status==='blocked'));
assert.ok(!calls().some(c=>c.event==='PostToolUse'));
console.log('PASS rejection: tool error, blocked notice, no PostToolUse');
const second=await formFor(id,form.id);
assert.notEqual(second.id,form.id);
assert.equal((await forms(id)).length,1);
await frames(7);
await until('new decision',async()=> (await visible()).includes('Bu seferlik izin ver'));
await capture('retry');
await decide('Bu seferlik izin ver');
const success=await until('completed glob',async()=>(await tools(id)).find(v=>v.state.status==='completed'));
assert.ok(JSON.stringify(success.state.content).includes(join(project,'packages/example/package.json')));
await until('one post callback',()=>calls().some(c=>c.event==='PostToolUse'));
assert.deepEqual(calls().map(c=>c.event),['PreToolUse','PreToolUse','PostToolUse']);
assert.ok(calls().every(c=>c.tool==='glob' && c.pattern==='packages/*/package.json'));
await until('no pending form',async()=>!(await forms(id)).length);
await frames(8);
assert.ok(!(await visible()).includes('Bu seferlik izin ver'));
console.log('PASS fresh form, one explicit grant, expected path, exactly one PostToolUse, no pending form or dock');
await capture('complete');

const postCount=()=>calls().filter(c=>c.event==='PostToolUse').length;
const started=Date.now();
const other=await open('Yanıtsız araç çağrısı');
assert.notEqual(other.id,id);
assert.equal(postCount(),1);
assert.equal((await tools(other.id))[0].state.status,'running');
assert.equal((await forms(other.id)).length,1);
console.log('PASS identical arguments in a new session still require approval');
await until('real tool approval deadline',async()=>{
 await delay(1200);
 return !(await forms(other.id)).some(f=>f.id===other.form.id);
},140000);
const elapsed = Math.round((Date.now()-started)/1000);
assert.ok(elapsed>=118 && elapsed<140,'unexpected expiry time: '+elapsed);
await until('expired tool',async()=>(await tools(other.id)).some(v=>v.state.status==='error'));
assert.equal(postCount(),1);
console.log('PASS unanswered tool call expired, no matching pending form or execution, elapsed from prompt (seconds):',elapsed);
await frames(10);
const cancel=await open('Onay isteğini kapat');
await click('Yok say');
await delay(800);
await frames(9);
await until('cancelled tool',async()=>(await tools(cancel.id)).some(v=>v.state.status==='error'));
assert.ok(!(await forms(cancel.id)).some(f=>f.id===cancel.form.id));
assert.equal(postCount(),1);
console.log('PASS dismissal left the new call blocked');


}finally{socket.close();}
