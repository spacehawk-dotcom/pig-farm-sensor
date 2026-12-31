import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,webcrypto as crypto} from 'node:crypto';
import vm from 'node:vm';
import {access,origin,session} from '../netlify/functions/lib/device-access.mjs';

const html=readFileSync('devices.html','utf8');
const source=readFileSync('farm-device.js','utf8');
const tick=()=>new Promise(r=>setImmediate(r));
const key=async()=>{
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const fingerprint=createHash('sha256').update(Buffer.from(await crypto.subtle.exportKey('spki',pair.publicKey))).digest('hex');
  return {pair,fingerprint};
};
class Element{
  children=[];
  textContent='';
  get childElementCount(){return this.children.length}
  append(...nodes){for(const n of nodes)n.parent=this;this.children.push(...nodes)}
  replaceChildren(){this.children=[]}
  prepend(n){n.parent=this;this.children.unshift(n)}
  remove(){this.parent.children=this.parent.children.filter(c=>c!==this)}
  find(text){return this.children.find(c=>c.textContent===text)}
}
async function fixture({owner=true,failure='',expired=false}={}){
  const uid='mobile',phone=await key(),employee=await key();
  let cookie='',now=Date.now(),input=employee.fingerprint.slice(0,12),reads=0,lists=0,batches=0;
  const record=(k,status)=>({label:'test',fingerprint:k.fingerprint,requested:now,status,version:0,until:0,sessions:[]});
  const store=new Map([
    ['sungam_security/owner',{uid:owner?uid:'somebody',fingerprint:phone.fingerprint}],
    ['sungam_devices/mobile',record(phone,'active')],
    ['sungam_devices/staff',{...record(employee,'pending'),requested:expired?now-90000000:now}],
    ['sungam_devices/other',record(await key(),'active')]
  ]);
  const snap=id=>({id:id.split('/')[1],data:()=>store.get(id)});
  const db={
    doc:id=>({id}),
    collection:name=>({orderBy:()=>({get:async()=>{
      lists++;
      const docs=[...store.keys()].filter(k=>k.startsWith(name+'/')).map(snap);
      reads+=docs.length;return {docs};
    }})}),
    runTransaction:async fn=>{
      const writes=new Map();
      const result=await fn({
        get:ref=>{reads++;return snap(ref.id)},
        getAll:(...refs)=>{batches++;reads+=refs.length;return refs.map(r=>snap(r.id))},
        update:(ref,data)=>writes.set(ref.id,{...store.get(ref.id),...data}),
        set:(ref,data)=>writes.set(ref.id,data)
      });
      for(const [k,v] of writes)store.set(k,v);
      return result;
    }
  };
  const calls=[],nodes={};
  for(const [tag,id] of html.matchAll(/<[^>]+ id="([^"]+)"[^>]*>/g)){
    nodes[id]=Object.assign(new Element(),{hidden:tag.includes(' hidden')});
  }
  const req=result=>{const r={result};queueMicrotask(()=>r.onsuccess());return r};
  const window={FarmSession:{user:async()=>({uid,getIdToken:async()=>'fixture'})}};window.parent=window;
  const stats=()=>({reads,lists,batches});
  const fetch=async(url,{body})=>{
    body=JSON.parse(body);calls.push(body.action);
    if(body.action==='approve'&&failure==='conflict')return {ok:false,status:409};
    const result=await access({db,uid,body,clock:()=>now,cookie:session(new Request(origin,{headers:{cookie}}))});
    if(result.setCookie){cookie=result.setCookie.split(';')[0];delete result.setCookie}
    if(body.action==='approve'&&failure==='lost')throw Error('lost response');
    return {ok:true,json:async()=>result};
  };
  vm.runInNewContext(source,{window,crypto,fetch,URLSearchParams,TextEncoder,btoa,
    Date:class extends Date{static now(){return now}},
    document:{getElementById:id=>nodes[id],createElement:()=>new Element(),createTextNode:()=>new Element()},
    navigator:{userAgent:'test'},location:new URL(origin+'/devices.html?manage=1'),prompt:()=>input,alert(){},
    indexedDB:{open:()=>req({transaction:()=>({objectStore:()=>({get:()=>req(phone.pair)})}),close(){}})}
  });
  for(let i=0;i<2000&&nodes.launcher.hidden;i++)await tick();
  assert.equal(nodes.launcher.hidden,false);
  return {calls,nodes,store,stats,setCode:v=>{input=v},advance:()=>{now+=610000},
    approve:()=>nodes.pending.children[0].find('확인 코드로 승인').onclick()};
}
test('owner roster and approval each use two calls, one query total, no optimistic update',async()=>{
  const f=await fixture();
  assert.deepEqual(f.calls,['challenge','manage']);
  assert.deepEqual(f.stats(),{reads:7,lists:1,batches:1});
  assert.equal(f.nodes.pending.childElementCount,1);
  const other=f.nodes.list.children[0];
  const p=f.approve();
  assert.equal(f.nodes.pending.childElementCount,1);
  await f.approve();await p;
  assert.deepEqual(f.calls,['challenge','manage','challenge','approve']);
  assert.deepEqual(f.stats(),{reads:12,lists:1,batches:2});
  assert.equal(f.store.get('sungam_devices/staff').status,'active');
  assert.equal(f.nodes.pending.childElementCount,0);
  assert.match(f.nodes.decision.textContent,/승인 완료/);
  assert.equal(f.nodes.list.children[1],other);
  assert.ok(f.nodes.list.children[0].find('승인 해제'));
});
test('employee login has no roster',async()=>{
  const f=await fixture({owner:false});
  assert.equal(f.stats().lists,0);assert.ok(f.nodes.requests.hidden&&f.nodes.manage.hidden);
});
test('wrong code or expired request cannot start an approval',async()=>{
  const f=await fixture();f.setCode('wrong');await f.approve();
  assert.equal(f.calls.length,2);
  assert.equal(f.store.get('sungam_devices/staff').status,'pending');
  assert.equal((await fixture({expired:true})).nodes.pending.childElementCount,0);
});
test('expired session gets a new signed login before approval',async()=>{
  const f=await fixture();f.advance();await f.approve();
  assert.deepEqual(f.calls.slice(2),['challenge','login','challenge','approve']);
  assert.match(f.nodes.decision.textContent,/승인 완료/);
});
for(const failure of ['conflict','lost'])test('no false success or automatic resubmission on '+failure,async()=>{
  const f=await fixture({failure});await f.approve();
  assert.match(f.nodes.decision.textContent,/새로고침/);
  assert.doesNotMatch(f.nodes.decision.textContent,/승인 완료/);
  await f.nodes.reloadRequests.onclick();
  assert.equal(f.nodes.pending.childElementCount,failure==='lost'?0:1);
  assert.equal(f.calls.filter(a=>a==='approve').length,1);
});
