import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync('devices.html','utf8');
const source=readFileSync('farm-device.js','utf8');
const google='Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 GSA/350.0 Mobile/15E148 Safari/604.1';
const safari='Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/18.3 Mobile/15E148 Safari/604.1';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

async function open({ua=safari,path='/index',keys=[],remembered=false,status='active',apps=['index'],storage=true,challengeError=false,restore,paused=false}={}){
  const nodes={},moves=[],calls=[],copied=[];
  for(const [tag,id] of html.matchAll(/<[^>]+ id="([^"]+)"[^>]*>/g))
    nodes[id]={hidden:tag.includes(' hidden')};
  const request=result=>{
    const r={result};queueMicrotask(()=>r.onsuccess());return r;
  };
  const auth={async setPersistence(mode){calls.push(mode);if(!storage)throw Error()}};
  const window={firebase:{auth:{Auth:{Persistence:{LOCAL:'local'}}}},FarmSession:{
    app:{auth:()=>auth},user:async()=>({uid:'employee',getIdToken:async()=>'test'})
  }};
  window.parent=window;
  const url=new URL(path,'https://sungamfarm.netlify.app');
  const context={
    window,document:{documentElement:{dataset:{approvalPaused:String(paused)}},getElementById:id=>nodes[id]},navigator:{userAgent:ua,clipboard:{writeText:t=>copied.push(t)}},
    URLSearchParams,TextEncoder,btoa,setTimeout:fn=>queueMicrotask(fn),
    location:{origin:url.origin,pathname:url.pathname,search:url.search,
      replace:next=>moves.push(next),reload:()=>moves.push('reload')},
    localStorage:{getItem:()=>remembered?'1':null,setItem(){}},
    sessionStorage:{getItem:()=>null,setItem(){}},
    indexedDB:{open:()=>request({transaction:()=>({objectStore:()=>({get:()=>request(keys.shift())})}),close(){}})},
    crypto:{subtle:{exportKey:async()=>new ArrayBuffer(0),sign:async()=>new ArrayBuffer(0)}},
    fetch:async(_,options)=>{
      const {action}=JSON.parse(options.body);calls.push(action);
      if(challengeError&&action==='challenge')return {ok:false,status:404};
      if(action==='restore'&&restore)status=restore;
      if(action==='restore'&&status==='conflict')return {ok:false,status:403};
      if(action==='login'&&status==='unknown')return {ok:false,status:404};
      return {ok:true,json:async()=>({uid:'employee',nonce:'test',fingerprint:'a'.repeat(64),status,apps})};
    }
  };
  vm.runInNewContext(source,context);
  await tick();
  return {nodes,moves,calls,copied};
}
test('old registration bookmarks return to index while paused and do not enroll anyone',async()=>{
  for(const ua of [safari,google,'KakaoTalk']){
    const f=await open({ua,path:'/devices.html?denied=1',paused:true});
    assert.deepEqual(f.moves,['/index']);
    assert.deepEqual(f.calls,[]);
    assert.equal(f.nodes.enroll.onsubmit,undefined);
  }
  const f=await open({path:'/devices.html?manage=1',paused:true});
  assert.ok(f.nodes.enroll.hidden&&f.nodes.manage.hidden);
  assert.equal(f.nodes.home.hidden,false);
});
test('unregistered embedded browsers offer a fixed external URL without requesting enrollment',async()=>{
  for(const ua of [google,'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148','Android 15; wv)']){
    const {nodes,calls,copied}=await open({ua,path:'/devices.html?next=https://example.invalid'});
    assert.equal(nodes.external.hidden,false);
    assert.equal(nodes.enroll.onsubmit,undefined);
    await nodes.copyAddress.onclick();
    assert.deepEqual(copied,['https://sungamfarm.netlify.app/index']);
    assert.deepEqual(calls,[]);
  }
});
test('stored approval in a Google app browser still signs instead of prompting again',async()=>{
  const f=await open({ua:google,keys:[{}]});
  assert.deepEqual(f.calls,['challenge','login']);
  assert.deepEqual(f.moves,['reload']);
  assert.ok(f.nodes.enroll.hidden);
});
test('signed employee returns from registration bookmark, explicit management remains available',async()=>{
  for(const [path,expected] of [['/devices.html',['/index']],['/devices.html?manage=1',[]],['/devices.html?denied=1',[]]]){
    const f=await open({path,keys:[{}]});
    assert.deepEqual(f.moves,expected);
    assert.deepEqual(f.calls,['challenge','manage']);
    assert.ok(f.nodes.enroll.hidden);
  }
});
test('employees without livestock access return to their app list',async()=>{
  const f=await open({path:'/devices.html',keys:[{}],apps:['feed']});
  assert.deepEqual(f.moves,['/admin']);
});
test('one empty read after resume is retried and the local hint alone never authorizes',async()=>{
  const restored=await open({remembered:true,keys:[undefined,{}]});
  assert.deepEqual(restored.moves,['reload']);
  assert.ok(restored.nodes.enroll.hidden);
  const lost=await open({remembered:true});
  assert.deepEqual(lost.calls,[]);
  assert.deepEqual(lost.moves,[]);
  assert.equal(lost.nodes.enroll.hidden,false);
  assert.match(lost.nodes.state.textContent,/기기 키를 찾지 못했습니다/);
});
test('fresh anonymous identity or duplicate pending request restores only after another login',async()=>{
  for(const status of ['unknown','pending']){
    const f=await open({keys:[{},{},{}],status,restore:'active'});
    assert.deepEqual(f.calls,['challenge','login','challenge','restore','challenge','login']);
    assert.deepEqual(f.moves,['reload']);
    assert.ok(f.nodes.enroll.hidden);
  }
  const conflict=await open({keys:[{},{}],status:'unknown',restore:'conflict'});
  assert.ok(conflict.nodes.enroll.hidden);
  assert.deepEqual(conflict.moves,[]);
  assert.match(conflict.nodes.state.textContent,/관리자/);
  const missing=await open({keys:[{},{}],status:'unknown',restore:'missing'});
  assert.equal(missing.nodes.enroll.hidden,false);
  assert.match(missing.nodes.state.textContent,/일치하는 등록 기록이 없습니다/);
  assert.ok(!missing.calls.includes('request'));
});
test('storage failure, missing endpoint and revocation cannot cause automatic re-enrollment',async()=>{
  const f=await open({storage:false});
  f.nodes.label.value='test';
  f.nodes.enroll.onsubmit({preventDefault(){}});
  await tick();
  assert.deepEqual(f.calls,['local']);
  assert.match(f.nodes.state.textContent,/저장/);
  for(const options of [{challengeError:true},{status:'revoked'}]){
    const denied=await open({...options,keys:[{}]});
    assert.ok(denied.nodes.enroll.hidden);
    assert.deepEqual(denied.moves,[]);
    assert.ok(!denied.calls.includes('request'));
  }
});
