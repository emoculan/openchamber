import {readFileSync,existsSync,writeFileSync,mkdtempSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
const {root,desktop,project}=JSON.parse(readFileSync(process.argv[2],'utf8').split('\n')[0])
const withHooks=process.env.EXPECT_HOOKS==='yes'
assert.match(root,/^\/tmp\/oc-hook-acceptance-\w+$/)
assert.equal(project,join(root,'project'))
assert.ok((await (await fetch('http://127.0.0.1:'+desktop+'/health')).json()).isOpenCodeReady)
const profile=mkdtempSync(join(root,'chrome-'))
const home=join(root,'home')
const app=spawn('/opt/google/chrome/chrome',['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--disable-sync','--user-data-dir='+profile,'--remote-debugging-port=0','--disable-extensions','--password-store=basic','--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=localhost;127.0.0.1','--lang=en-US','about:blank'],{cwd:root,stdio:'ignore',env:{HOME:home,PATH:'/usr/bin:/bin',TMPDIR:join(root,'tmp'),XDG_CONFIG_HOME:join(profile,'config'),XDG_DATA_HOME:join(profile,'data'),XDG_CACHE_HOME:join(profile,'cache'),LANG:'C.UTF-8'}})
const until=async(label,fn)=>{for(let i=0;i<80;i++){if(app.exitCode!==null)throw Error('chrome exited '+app.exitCode);const v=await fn();if(v)return v;await wait(175)}throw Error('missing '+label)}
let socket,send
try {
const portFile=join(profile,'DevToolsActivePort')
await until('chrome',()=>existsSync(portFile))
const cdp=+readFileSync(portFile,'utf8').split('\n')[0]
const page=await until('page',async()=>(await (await fetch('http://127.0.0.1:'+cdp+'/json/list')).json()).find(p=>p.type==='page'&&p.url==='about:blank'))
socket=new WebSocket(page.webSocketDebuggerUrl)
await new Promise((ok,no)=>{socket.onopen=ok; socket.onerror=no})
const calls=new Map()
let seq=0
socket.onmessage=e=>{const {id,result,error}=JSON.parse(e.data);const pending=calls.get(id);if(!pending)return;calls.delete(id);if(error) pending.no(Error(error.message));else pending.ok(result)}
send=(method,params={})=>new Promise((ok,no)=>{const id=++seq;calls.set(id,{ok,no});socket.send(JSON.stringify({id,method,params}))})
const evaluate=async expression=>{const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(exceptionDetails) throw Error(exceptionDetails.text);return result.value}
const body=()=>evaluate('document.body?.innerText || ""')
const buttonList=()=>evaluate('Array.from(document.querySelectorAll("button,[role=button],a")).filter(b=>b.checkVisibility()).map(b=>[b.ariaLabel,b.title,b.innerText?.slice(0,48)].filter(Boolean).join(" ")).filter(Boolean).slice(0,27)')
const capture=async name=>writeFileSync(join(root,name+'.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'))
const nav=async(mobile,dark=false)=>{
 await send('Emulation.setDeviceMetricsOverride',{width:mobile?390:1440,height:mobile?844:1050,deviceScaleFactor:1,mobile})
 await send('Emulation.setTouchEmulationEnabled',{enabled:mobile})
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:dark?'dark':'light'}]})
 await send('Page.navigate',{url:'http://127.0.0.1:'+desktop+(mobile?'/mobile.html':'/')})
 await wait(3000)
}

const click=async (name,mobile)=>{
 const point=await until(name,()=>evaluate('(()=>{const t='+JSON.stringify(name)+';const b=Array.from(document.querySelectorAll("button,[role=button],[role=menuitem],a")).find(b=>b.checkVisibility() && [b.ariaLabel,b.title,b.innerText?.trim()].includes(t));if(!b)return null;b.scrollIntoView({block:"center"});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()'))
 if(mobile){await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})}
 else for (const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1})
 await wait(650)
}

for(const mobile of [true,false]){
 for(const dark of [false,true]){
  const label=(mobile?'mobile':'web')+'-'+(dark?'dark':'light')
  await nav(mobile,dark)
  if(mobile) await click('Open sessions and projects',true)
  await click('Settings',mobile)
  const list=await until('OpenCode group',async()=>{
   const text=(await body()).split('\n').map(v=>v.trim())
   return text.includes('Plugins')&&text.includes('OpenCode')&&text.includes('Skills catalog')?text:null
  })
  assert.equal(list.includes('Hooks'),withHooks)
  const pos=await evaluate('(()=>{const b=Array.from(document.querySelectorAll("button,[role=button],a")).find(b=>b.checkVisibility()&&b.innerText?.trim()==="Plugins");if(!b)return false;b.scrollIntoView({block:"center"});return true})()')
  assert.ok(pos)
  await wait(650)
  const theme=await evaluate('getComputedStyle(document.body).backgroundColor')
  await capture(label)
  console.log('PASS',label,'Plugins and Skills present, Hooks visible',withHooks,'body',theme)
  if(withHooks){
   await click('Hooks',mobile)
   await until('the approved fixture hook',async()=>(await body()).includes('Fixture PreToolUse'))
   console.log('PASS',label,'hook settings show the existing approved hook')
   await capture(label+'-hook')
  }
 }
}
const legacy=JSON.parse(readFileSync(join(root,'original.json'),'utf8'))
for(const [key,value] of Object.entries(legacy))assert.equal(readFileSync(join(root,'home/.config/openchamber',key),'utf8'),JSON.stringify(value))
assert.equal(existsSync(join(root,'triggered')),false)
console.log('PASS navigation left the approval and configuration unchanged without running any hook')
 } finally {
 if (socket?.readyState === 1) {socket.send(JSON.stringify({id:9999,method:'Browser.close'}));await wait(250);socket.close()}
 if (app.exitCode===null) app.kill('SIGTERM')
}
