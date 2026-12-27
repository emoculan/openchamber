import {existsSync} from 'node:fs';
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
const withHooks = process.env.EXPECT_HOOKS === 'yes';
try {
 assert.equal(project,join(root,'project'));
 const settings=await api('/api/config/settings');
 assert.ok(JSON.stringify(settings).includes(JSON.stringify(project)));
 const snapshot=JSON.parse(readFileSync(join(root,'original.json'),'utf8'));
 const untouched=(called=false)=>{
   for (const [key, value] of Object.entries(snapshot)) {
     assert.equal(readFileSync(join(root,'home/.config/openchamber',key),'utf8'),JSON.stringify(value));
   }
   assert.equal(existsSync(join(root,'triggered')),called);
 };
 untouched();
 if (withHooks) {
  const active=(await api('/api/hooks')).global.hooks;
  assert.equal(active.length,1);
  assert.equal(active[0].id,'fixture-PreToolUse');
  assert.equal(active[0].approved,true);
  const unauthorized=await fetch(base+'/api/openchamber/hooks/event',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  assert.equal(unauthorized.status,401);
  console.log('PASS old approval recognized and unauthenticated callback rejected');
 } else {
  for (const [path,method] of [['/api/hooks','GET'],['/api/hooks','PUT'],['/api/openchamber/hooks/event','POST']]) {
   const response=await fetch(base+path,{method,headers:{'content-type':'application/json','x-opencode-directory':project},
    body:method==='GET'?undefined:JSON.stringify({})});
   const page=response.headers.get('content-type')?.includes('text/html');
   console.log(method,path,response.status,page?'HTML':'no page');
   assert.equal(response.status,404);
   await response.body?.cancel();
  }
  console.log('PASS no public hook configuration endpoint or plugin callback');
 }
 const title='Paketleri bul';
 const {sessionId:id}=await api('/api/openchamber/sessions',{directory:project,title,providerID:'perf',modelID:model});
 assert.ok(id);
 await api('/api/session/'+id+'/prompt',{text:title,model:{providerID:'perf',id:model}});
 const messages=async()=>(await api('/api/session/'+id+'/message?directory='+encodeURIComponent(project))).data;
 const forms=async()=>(await api('/api/session/'+id+'/form')).data;
 const found=await until('completed glob without authorization',async()=>{
   assert.equal((await forms()).length,0);
   return (await messages()).flatMap(m=>m.parts??m.content??[]).find(t=>t.type==='tool' && t.state.status==='completed');
 });
 assert.ok(JSON.stringify(found.state.content).includes(join(project,'packages/example/package.json')));
 if(!withHooks) assert.ok(!(await messages()).some(m=>m.metadata?.hookNotice));
 assert.equal((await forms()).length,0);
 await delay(1000);
 untouched(withHooks);
 if (withHooks) console.log('PASS the approved legacy hook ran and the bundled server returned the expected file');
 else console.log('PASS the bundled server found the expected file without invoking the approved legacy hook, producing a hook notice or opening a form');
 console.log('PASS both old configuration files are byte-identical');
 await until('the fixture session',async()=> (await visible()).includes(title));
 await evaluate('Array.from(document.querySelectorAll("button,[role=button]")).find(e=>e.innerText?.trim()==="Paketleri bul")?.click()');
 await delay(700);
 await capture('release-chat');
 const button=await evaluate(`(()=>{const b=Array.from(document.querySelectorAll("button,[role=button],a")).find(b=>b.checkVisibility() && /^(Ayarlar|Settings)$/.test(b.ariaLabel||b.title));if(!b) return false;b.click();return true;})()`);
 if (!button) {
   for(const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,modifiers:2,key:',',code:'Comma',windowsVirtualKeyCode:188});
 }
 await until('settings view',async()=> /OpenCode/.test(await visible()) && /Genel|Görünüm|General|Appearance/.test(await visible()));
 await delay(800);
 const scrolled=await evaluate(`(()=>{const label=Array.from(document.querySelectorAll("span,p,h3,h4,div")).find(n=>n.checkVisibility() && n.innerText?.trim()==="OpenCode" && n.childElementCount===0);if(!label)return false;label.scrollIntoView({block:"start",behavior:"instant"});return true;})()`);
 if(!scrolled) await evaluate(`Array.from(document.querySelectorAll('div,nav')).filter(n=>n.scrollHeight>n.clientHeight+20 && n.innerText?.includes("OpenCode") && n.innerText?.includes("Genel")).forEach(n=>n.scrollTop=n.scrollHeight)`);
 await delay(600);
 await capture('release-settings');
 const view=await visible();
 assert.equal(view.split('\n').map(line=>line.trim()).some(s=>s==='Kancalar'||s==='Hooks'),withHooks);
 console.log('PASS custom hook settings visible:',withHooks);
 untouched(withHooks);
} catch(error) {
 await capture('failure').catch(()=>{});
 throw error;
} finally { socket.close(); }
