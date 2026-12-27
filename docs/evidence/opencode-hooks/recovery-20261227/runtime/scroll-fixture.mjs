for(const port of [19227,19228]){
 const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const page=pages.find(p=>p.type==='page'&&p.url.startsWith('openchamber-ui://'));const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true})); let id=0;
 const call=(method,params={})=>new Promise((resolve,reject)=>{const key=++id;const callback=e=>{const m=JSON.parse(e.data);if(m.id===key){ws.removeEventListener('message',callback);resolve(m.result)}};ws.addEventListener('message',callback);ws.send(JSON.stringify({id:key,method,params}));setTimeout(()=>reject(new Error('timeout')),5000).unref()});
 const inspect=()=>call('Runtime.evaluate',{expression:`(() => {const e=document.querySelector('.chat-scroll'); const rows=[...e.querySelectorAll('[data-notice-row]')].map(n=>({title:n.innerText.split('\\n')[0],y:Math.round(n.getBoundingClientRect().top)}));return {top:e.scrollTop,total:e.scrollHeight,client:e.clientHeight,rows,warning:e.innerText.includes('Hook warning: UserPromptSubmit'),sessionStart:e.innerText.includes('Hook completed: SessionStart')}})()`,returnByValue:true}).then(m=>m.result.value);
 console.log('before',port,await inspect());
 for(let i=0;i<8;i++){await call('Input.dispatchMouseEvent',{type:'mouseWheel',x:550,y:350,deltaX:0,deltaY:-1100,modifiers:0});await new Promise(r=>setTimeout(r,200));}
 await new Promise(r=>setTimeout(r,1300));
 console.log('after wheel',port,await inspect());
 await new Promise(r=>setTimeout(r,1300)); console.log('settled',port,await inspect());ws.close();
}
