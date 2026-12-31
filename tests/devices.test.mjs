import test from 'node:test';
import assert from 'node:assert/strict';
import {checkFlow} from '../security/device-flow.mjs';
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
    const route=readFileSync('netlify/functions/farm-page.mjs','utf8');
    for(const file of readdirSync('.').filter(f=>f.endsWith('.html')&&f!=='devices.html'))assert.ok(route.includes('"/'+file+'"'),file);
    assert.throws(()=>build('enforced'));
    build('enroll');
    assert.deepEqual(readdirSync(join(dir,'farm-public')).filter(f=>f.endsWith('.html')),['devices.html']);
    cpSync('index.html',join(dir,'farm-public','index.html'));
    assert.throws(()=>build('enforce'));
  }finally{rmSync(dir,{recursive:true,force:true})}
});

import {config,servePage} from '../netlify/functions/farm-page.mjs';
import {origin,session} from '../netlify/functions/lib/device-access.mjs';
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
