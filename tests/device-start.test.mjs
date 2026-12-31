import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {servePage} from '../netlify/functions/farm-page.mjs';
import {origin,session,pageAccess} from '../netlify/functions/lib/device-access.mjs';

const watch=readFileSync('device-watch.js','utf8');
test('freshness is exact to the current cookie, template reuse never caches permission decisions',async t=>{
  const mode=process.env.SUNGAM_DEVICE_MODE;
  t.after(()=>{if(mode==null)delete process.env.SUNGAM_DEVICE_MODE;else process.env.SUNGAM_DEVICE_MODE=mode});
  process.env.SUNGAM_DEVICE_MODE='enroll';
  const req=path=>new Request(origin+path,{headers:{cookie:'__Host-sungam=test.'+'a'.repeat(43)}});
  const expires=Date.now()+590000;
  const current={digest:session(req('/')).digest,expires};
  const record={status:'active',apps:'index,feed',until:expires,sessions:[current,{digest:'another',expires}]};
  let reads=0;
  const db={doc:id=>({get:()=>{reads++;assert.equal(id,'sungam_devices/test');return {data:()=>record}}})};
  const get=async(path='/admin')=>servePage(req(path),async()=>db);
  const page=async()=>{const r=await get();assert.match(r.headers.get('Cache-Control'),/no-store/);return r.text()};
  assert.match(await page(),/data-apps="index,feed" data-fresh="1"/);
  assert.equal(reads,1);
  record.apps='memo';
  assert.match(await page(),/data-apps="memo" data-fresh="1"/);
  assert.equal(reads,2);
  assert.equal((await get('/feed')).status,303);
  assert.equal(await pageAccess(db,req('/feeders'),'feeders'),false);
  assert.deepEqual(await pageAccess(db,req('/memo'),'memo'),['memo']);
  current.expires=Date.now()+200000;
  assert.match(await page(),/data-fresh="0"/);
  current.expires=expires;
  record.until=Date.now()+200000;
  assert.match(await page(),/data-fresh="0"/);
  record.until=expires;
  process.env.SUNGAM_DEVICE_MODE='enforce';
  assert.match(await page(),/data-fresh="0"/);
  record.status='revoked';
  assert.doesNotMatch(await page(),/device-watch|앱 런처/);
  record.status='active';
  current.expires=Date.now()-1;
  assert.doesNotMatch(await page(),/device-watch|앱 런처/);
});

function start(fresh,elapsed=700,hidden=false){
  let now=1000000;
  const handlers={},frames=[],timers=new Set(),redirects=[],style={};
  const on=(type,cb)=>{handlers[type]=cb};
  const document={hidden,documentElement:{style},currentScript:{dataset:{page:'index',fresh}},
    addEventListener:on,body:{append:f=>frames.push(f)},createElement:()=>({contentWindow:{},remove(){this.removed=true}})};
  vm.runInNewContext(watch,{document,location:{origin,replace:r=>redirects.push(r)},
    performance:{now:()=>elapsed},sessionStorage:{removeItem(){}},Date:{now:()=>now},addEventListener:on,
    setTimeout:(fn,ms)=>{const task={fn,ms};timers.add(task);return task},clearTimeout:task=>timers.delete(task),
    dispatchEvent(){},CustomEvent:class{}});
  return {frames,document,style,handlers,redirects,timers,advance:ms=>{now+=ms},
    reply:(state,apps)=>handlers.message({origin,source:frames.at(-1).contentWindow,data:{type:'farm-device',state,apps}})};
}
test('fresh entry skips the iframe until the next check, permission removal locks',()=>{
  const f=start('1');
  assert.equal(f.frames.length,0);
  const [timer]=f.timers;
  assert.equal(timer.ms,179300);timer.fn();
  assert.equal(f.frames[0].src,'/devices.html?renew=1');
  f.reply('active',['memo']);
  assert.deepEqual(f.redirects,['/devices.html']);
});
test('short, unknown, delayed and initially background sessions still verify',()=>{
  assert.match(start('0').frames[0].src,/sign=1/);
  assert.equal(start(undefined).frames.length,1);
  assert.equal(start('1',190000).frames.length,1);
  const f=start('0',300,true);
  f.document.hidden=false;f.handlers.visibilitychange();
  assert.equal(f.frames.length,1);
  f.reply('denied');
  assert.equal(f.style.visibility,'hidden');
});
test('back/forward restore waits for authorization, foreground checks continue',()=>{
  const f=start('1');
  f.handlers.pagehide();f.handlers.pageshow({persisted:true});
  assert.equal(f.style.visibility,'hidden');
  assert.equal(f.frames.length,1);
  f.reply('active',['index']);assert.equal(f.style.visibility,'');
  f.advance(61000);f.handlers.visibilitychange();assert.equal(f.frames.length,2);
  f.reply('denied');assert.equal(f.style.visibility,'hidden');
});
test('launcher loads legacy libraries only for local memo users',()=>{
  const html=readFileSync('admin.html','utf8');
  assert.doesNotMatch(html.split('</head>')[0],/tailwindcss|font-awesome/);
  const source=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for(const memos of [[],[{content:'fixture'}]]){
    const resources=[];let boot,visible=false;
    const document={addEventListener:(name,fn)=>{if(name==='DOMContentLoaded')boot=fn},
      getElementById:()=>({classList:{remove:()=>{visible=true}}}),createElement:()=>({}),head:{append:(...args)=>resources.push(...args)}};
    vm.runInNewContext(source,{document,localStorage:{getItem:()=>JSON.stringify(memos)},console});
    boot();assert.equal(visible,!!memos.length);assert.equal(resources.length,memos.length?2:0);
  }
});
test('return login still signs, omits device details and never opens a denied page',async()=>{
  for(const variant of ['allowed','denied','renew','sign']){
    const embedded=variant==='renew'||variant==='sign';
    const calls=[],moves=[],nodes={};
    const req=result=>{const r={result};queueMicrotask(()=>r.onsuccess());return r};
    const window={FarmSession:{user:async()=>({uid:'fixture',getIdToken:async()=>'test'})}};
    window.parent=embedded?{postMessage:m=>moves.push(m.state)}:window;
    const page=embedded?'/devices.html?renew=1'+(variant==='sign'?'&sign=1':''):'/feed';
    vm.runInNewContext(readFileSync('farm-device.js','utf8'),{
      window,parent:window.parent,navigator:{userAgent:'test'},URLSearchParams,TextEncoder,btoa,
      document:{getElementById:id=>nodes[id]??={hidden:true}},
      location:{origin,pathname:new URL(origin+page).pathname,search:new URL(origin+page).search,
        replace:url=>moves.push(url),reload:()=>moves.push('reload')},
      sessionStorage:{getItem:()=>null,setItem(){}},
      indexedDB:{open:()=>req({transaction:()=>({objectStore:()=>({get:()=>req({})})}),close(){}})},
      crypto:{subtle:{exportKey:async()=>new ArrayBuffer(0),sign:async()=>new ArrayBuffer(0)}},
      fetch:async(url,opts)=>{
        const {action}=JSON.parse(opts.body);calls.push(action);
        return {ok:true,json:async()=>({nonce:'test',uid:'fixture',status:'active',apps:variant==='denied'?[]:['feed']})};
      }
    });
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(calls,variant==='renew'?['menu']:['challenge','login']);
    assert.deepEqual(moves,[embedded?'active':variant==='denied'?'/devices.html?denied=1':'reload']);
    assert.equal(nodes.details.hidden,true);
  }
});
