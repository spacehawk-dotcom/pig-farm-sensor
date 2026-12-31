import test from 'node:test';
import assert from 'node:assert/strict';
import {checkFlow} from '../security/device-flow.mjs';
import {deviceApprovalPaused} from '../netlify/functions/lib/farm-policy.mjs';
import {readFileSync,mkdtempSync,cpSync,rmSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';

test('owner pin, key proof, replay, session scope, approval, revocation and stale mirror',async()=>{
  const store=new Map(),leases=new Map();
  const snapshot=id=>({id:id.split('/')[1],data:()=>store.get(id)});
  const db={
    doc:id=>({id,get:()=>snapshot(id),set:data=>store.set(id,data)}),
    collection:name=>({orderBy:()=>({get:()=>({docs:[...store.keys()].filter(k=>k.startsWith(name+'/')).map(snapshot)})})}),
    async runTransaction(callback){
      const pending=new Map();
      const result=await callback({get:ref=>ref.get(),set:(ref,data)=>pending.set(ref.id,data),
        update:(ref,data)=>pending.set(ref.id,{...store.get(ref.id),...data})});
      for(const [key,value] of pending)store.set(key,value);
      return result;
    }
  };
  await checkFlow(db,(id,lease)=>{leases.set(id,lease);return lease});
  assert.equal(leases.get('flow-pc').until,0);
});
test('enforced publication contains only registration HTML, fails closed on stale pages or typo',()=>{
  const dir=mkdtempSync(join(tmpdir(),'sungam-mode-'));
  const build=mode=>execFileSync(process.execPath,[join(process.cwd(),'security/build-public.mjs')],{
    cwd:dir,env:{...process.env,SUNGAM_DEVICE_MODE:mode},stdio:'pipe'});
  try{
    for(const file of readdirSync('.').filter(f=>/\.(html|js|css|svg)$/.test(f)))cpSync(file,join(dir,file));
    build('enforce');
    assert.deepEqual(readdirSync(join(dir,'farm-public')).filter(f=>f.endsWith('.html')),['devices.html']);
    assert.equal(readFileSync(join(dir,'farm-public','devices.html'),'utf8').includes('data-approval-paused="true"'),deviceApprovalPaused);
    const route=readFileSync('netlify/functions/farm-page.mjs','utf8');
    for(const file of readdirSync('.').filter(f=>f.endsWith('.html')&&f!=='devices.html'))assert.ok(route.includes('"/'+file+'"'),file);
    assert.throws(()=>build('enforced'));
    build('enroll');
    assert.deepEqual(readdirSync(join(dir,'farm-public')).filter(f=>f.endsWith('.html')),['devices.html']);
    cpSync('index.html',join(dir,'farm-public','index.html'));
    assert.throws(()=>build('enforce'));
  }finally{rmSync(dir,{recursive:true,force:true})}
});

import pageHandler,{config,servePage} from '../netlify/functions/farm-page.mjs';
import {origin,session,access,authorized} from '../netlify/functions/lib/device-access.mjs';
import {webcrypto,createHash} from 'node:crypto';

test('paused site opens all listed farm routes without a session, watcher or permission menu',async()=>{
  const open=deviceApprovalPaused?pageHandler:req=>servePage(req,()=>assert.fail('unexpected DB read'),true);
  for(const path of config.path){
    for(const cookie of ['', '__Host-sungam=expired.'+'a'.repeat(43)]){
      const response=await open(new Request(origin+path,{headers:{cookie}}));
      assert.equal(response.status,200,path);
      assert.match(response.headers.get('cache-control'),/no-store/);
      const html=await response.text();
      assert.match(html,/<base href="\/">/,path);
      assert.doesNotMatch(html,/farm-device\.js|farm-app-menu\.js|device-watch\.js|devices\.html|이 기기 등록 요청/,path);
      if(path==='/index'||path==='/admin')assert.match(html,/homeassistant\.tail27954d\.ts\.net\/local\/sungam-cctv\.html/);
    }
  }
  assert.equal((await open(new Request(origin+'/index',{method:'POST'}))).status,403);
  assert.equal((await open(new Request(origin+'/devices.html'))).status,403);
  assert.equal((await open(new Request('https://example.org/index'))).status,403);
});

async function recoveryFixture(){
  const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const der=Buffer.from(await webcrypto.subtle.exportKey('spki',pair.publicKey));
  const fingerprint=createHash('sha256').update(der).digest('hex'),key=der.toString('base64url');
  const pin={uid:'owner',fingerprint:'other'};
  const records=new Map([['sungam_security/owner',pin]]),leases=new Map();
  const path=id=>'sungam_devices/'+id;
  const doc=id=>({id,get:()=>snapshot(id)});
  const snapshot=id=>({ref:doc(id),id:id.split('/')[1],data:()=>records.get(id)});
  const db={doc,collection:name=>({where:(field,op,value)=>{
    assert.deepEqual([name,field,op],['sungam_devices','fingerprint','==']);
    return {limit:n=>({docs:[...records.keys()].filter(id=>id.startsWith(name+'/')&&
      records.get(id)[field]===value).slice(0,n).map(snapshot)})};
  }}),runTransaction:async cb=>{
    const writes=new Map();
    const result=await cb({get:ref=>ref.docs?ref:snapshot(ref.id),set:(ref,d)=>writes.set(ref.id,d),
      update:(ref,d)=>writes.set(ref.id,{...records.get(ref.id),...d})});
    for(const [id,value] of writes)records.set(id,value);
    return result;
  }};
  const send=body=>access({db,body,uid:'fresh',mirror:(id,lease)=>{leases.set(id,lease);return lease}});
  async function sign(action){
    const {nonce}=await send({action:'challenge'});
    const data=JSON.stringify(['sungam-v1',origin,'fresh',nonce,action,key,'','','']);
    const signature=Buffer.from(await webcrypto.subtle.sign(
      {name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(data))).toString('base64url');
    return {nonce,action,key,signature};
  }
  function add(id,status,fields={}){
    records.set(path(id),{status,label:'employee',fingerprint,version:3,requested:1,
      sessions:[],until:0,...fields});
  }
  return {add,read:id=>records.get(path(id)),pin,send,sign,db,leases};
}
test('original employee proof restores a changed identity, preserves restrictions and invalidates old sessions',async()=>{
  const f=await recoveryFixture();
  const req=cookie=>new Request(origin,{headers:{cookie}});
  const old=req('__Host-sungam=old.'+'a'.repeat(43)),until=Date.now()+60000;
  f.add('old','active',{apps:'index',decided:2,until,sessions:[{digest:session(old).digest,expires:until}]});
  f.add('fresh','pending');
  f.add('unrelated','active',{fingerprint:'different'});
  assert.ok(await authorized(f.db,old));
  const proof=await f.sign('restore');
  const result=await f.send(proof);
  assert.deepEqual(result,{status:'active'});
  assert.equal(f.read('fresh').decided,2);
  assert.equal(f.read('fresh').until,0);
  assert.equal(f.read('unrelated').status,'active');
  assert.equal(f.leases.get('old').until,0);
  assert.ok(!await authorized(f.db,old));
  await assert.rejects(f.send(proof),{status:409});
  const login=await f.send(await f.sign('login'));
  assert.deepEqual(login.apps,['index']);
  assert.ok(await authorized(f.db,req(login.setCookie),'fresh'));
});
test('same name, pending, revoked, ambiguous and owner records cannot grant access by recovery',async()=>{
  for(const kind of ['different','pending','revoked','duplicate','owner','wrongKey']){
    const f=await recoveryFixture();
    f.add('old',['pending','revoked'].includes(kind)?kind:'active',kind==='different'?{fingerprint:'other-key'}:{});
    if(kind==='owner')Object.assign(f.pin,{uid:'old',fingerprint:f.read('old').fingerprint});
    if(kind==='duplicate')f.add('duplicate','active');
    if(kind==='wrongKey')f.add('fresh','pending',{fingerprint:'other-key'});
    const proof=await f.sign('restore');
    await assert.rejects(f.send({...proof,action:'login'}),{status:403});
    if(kind==='different'||kind==='pending'){
      assert.equal((await f.send(proof)).status,kind==='pending'?'pending':'missing');
    }else await assert.rejects(f.send(proof),{status:403});
    assert.notEqual(f.read('fresh')?.status,'active');
    assert.equal(f.leases.size,0);
  }
});
test('all application URLs enforce a session on the server including direct and clean links',async()=>{
  const before=process.env.SUNGAM_DEVICE_MODE;
  process.env.SUNGAM_DEVICE_MODE='enforce';
  try{
    const cookie='__Host-sungam=owner.'+'x'.repeat(43);
    const open=(path,headers={})=>new Request(origin+path,{headers});
    const until=Date.now()+60000;
    const record={until,status:'active',sessions:[{digest:session(open('/',{cookie})).digest,expires:until}]};
    const load=async()=>({doc:path=>{assert.equal(path,'sungam_devices/owner');return {get:()=>({data:()=>record})}}});
    for (const path of config.path){
      const denied=await servePage(open(path),load);
      assert.equal(await denied.text(),readFileSync('devices.html','utf8'));
      const allowed=await servePage(open(path+'?from=test',{cookie}),load);
      assert.equal(allowed.status,200);
      assert.match(allowed.headers.get('Cache-Control'),/no-store/);
      const page=await allowed.text();
      assert.match(page,/device-watch.js/);
      assert.doesNotMatch(page,/db\.enablePersistence/);
    }
    assert.equal((await servePage(open('/other.html',{cookie}),load)).status,403);
    const failed=await servePage(open('/',{cookie}),()=>{throw Error()});
    assert.equal(failed.status,503);
    record.status='revoked';
    assert.match(await (await servePage(open('/',{cookie}),load)).text(),/이 기기 등록 요청/);
  }finally{
    if(before===undefined)delete process.env.SUNGAM_DEVICE_MODE;else process.env.SUNGAM_DEVICE_MODE=before;
  }
});
