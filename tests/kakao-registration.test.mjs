import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../farm-device.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../devices.html',import.meta.url),'utf8');
const url='https://sungamfarm.netlify.app/devices.html';
const target='kakaotalk://web/openExternal?url='+encodeURIComponent(url+'?from=kakao');
function page(userAgent,{query='',store=new Map(),blocked=false,frame=false}={}){
  const nodes={};
  for(const [tag,id] of html.matchAll(/<[^>]+ id="([^"]+)"[^>]*>/g)){
    nodes[id]={hidden:tag.includes(' hidden'),focus(){this.focused=true},select(){this.selected=true}};
  }
  const calls={db:0,auth:0,redirect:[],copy:[],posted:[]};
  const window={FarmSession:{user(){calls.auth++;throw Error()}}};
  window.parent=frame?{postMessage:(m,origin)=>calls.posted.push([m.state,origin])}:window;
  vm.runInNewContext(source,{
    window,parent:window.parent,document:{body:{},getElementById:id=>nodes[id]},
    navigator:{userAgent,clipboard:{async writeText(t){if(blocked)throw Error();calls.copy.push(t)}}},
    location:{pathname:'/devices.html',search:query,origin:new URL(url).origin,
      assign(t){calls.redirect.push(t);if(blocked)throw Error()}},
    sessionStorage:{getItem(k){if(blocked)throw Error();return store.get(k)},setItem(k,v){store.set(k,v)}},
    URLSearchParams,indexedDB:{open(){
      calls.db++;
      function request(result){const req={result};queueMicrotask(()=>req.onsuccess());return req}
      return request({transaction:()=>({objectStore:()=>({get:()=>request(undefined)})}),close(){}});
    }}
  });
  return {nodes,calls};
}
for(const [ua,help] of [['Android 15; KAKAOTALK 25.0',/더보기/],['iPhone; KakaoTalk/25',/공유/],['iPad; KAKAOTALK',/공유/]]){
  test(ua+' only attempts the farm URL and prevents in-app enrollment',async()=>{
    const {nodes,calls}=page(ua,{query:'?next=https://example.invalid&renew=1'});
    assert.deepEqual(calls.redirect,[target]);
    assert.equal(nodes.openExternal.href,target);
    assert.match(nodes.menuHelp.textContent,help);
    assert.equal(nodes.external.hidden,false);
    assert.equal(nodes.registration.hidden,true);
    assert.equal(nodes.enroll.onsubmit,undefined);
    assert.equal(calls.db+calls.auth,0);
    await nodes.copyAddress.onclick();
    assert.deepEqual(calls.copy,[url]);
  });
}
test('manual retry remains possible when custom schemes, clipboard and storage are blocked',async()=>{
  const {nodes,calls}=page('KakaoTalk',{blocked:true});
  assert.equal(nodes.openExternal.href,target);
  await nodes.copyAddress.onclick();
  assert.ok(nodes.registrationUrl.selected&&nodes.registrationUrl.focused);
  assert.match(nodes.copyStatus.textContent,/길게/);
  assert.equal(calls.db,0);
});
test('return URL, repeated navigation and invisible refresh do not relaunch',()=>{
  const store=new Map(), ua='KAKAOTALK';
  assert.equal(page(ua,{store}).calls.redirect.length,1);
  for(const options of [{store},{query:'?from=kakao',blocked:true},{query:'?renew=1',frame:true}]){
    const {nodes,calls}=page(ua,options);
    assert.deepEqual(calls.redirect,[]);
    assert.equal(calls.db,0);
    assert.equal(nodes.enroll.onsubmit,undefined);
    if(options.frame)assert.equal(calls.posted[0][0],'denied');
  }
});
for(const ua of ['Android Chrome','SamsungBrowser/25','iPhone Safari','Windows Edg/130']){
  test(ua+' normal enrollment still opens after handoff',async()=>{
    const {nodes,calls}=page(ua,{query:'?from=kakao'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(nodes.external.hidden,true);
    assert.equal(nodes.registration.hidden,false);
    assert.deepEqual(calls.redirect,[]);
    assert.equal(calls.db,1);
    assert.equal(nodes.enroll.hidden,false);
    assert.equal(typeof nodes.enroll.onsubmit,'function');
  });
}
