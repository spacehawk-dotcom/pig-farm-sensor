import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {viewer,parseCameras,tailnet} from '../.local/farm_viewer/server.mjs';
import retired from '../netlify/functions/camera-access.mjs';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {permissions,checkSelection} from '../netlify/functions/lib/farm-policy.mjs';
const host='homeassistant.tail27954d.ts.net:8946';
test('camera shortcut needs permission, and the relay is permanently disabled',async()=>{
  assert.ok(!permissions({}).includes('cctv'));
  assert.ok(permissions({},true).includes('cctv'));
  assert.equal(checkSelection(['owner']),false);
  assert.equal(checkSelection(['cctv','cctv']),false);
  for(const action of ['exchange','check']){
    const result=await retired(new Request('https://example.invalid/',{method:'POST',body:JSON.stringify({action,code:'t'.repeat(43)})}));
    assert.equal(result.status,410);
    assert.equal(result.headers.get('cache-control'),'no-store');
  }
});
test('CCTV stays on HA when privileges refresh on either farm menu',()=>{
  const ha='http://homeassistant.tail27954d.ts.net/local/sungam-cctv.html';
  for(const file of ['admin.html','index.html','devices.html']){
    const html=readFileSync(file,'utf8');
    assert.ok(html.includes('href="'+ha+'"'));
    assert.doesNotMatch(html,/view=cctv|:8946/);
  }
  const link={href:ha,style:{display:'flex'}};
  const window={};window.parent=window;
  let refresh;
  vm.runInNewContext(readFileSync('farm-app-menu.js','utf8'),{
    URL,window,location:new URL('https://sungamfarm.netlify.app/admin'),
    document:{createElement:()=>({}),querySelector:()=>({dataset:{apps:'index'}}),querySelectorAll:()=>[link]},
    addEventListener:(name,fn)=>{if(name==='farm-permissions')refresh=fn}
  });
  assert.equal(link.style.display,'none');
  refresh({detail:['index','cctv']});
  assert.equal(link.href,ha);
  assert.equal(link.style.display,'flex');
  refresh({detail:['index']});
  assert.equal(link.style.display,'none');
});
test('saved viewer links require approval and only navigate to the original HA page',async()=>{
  const html=readFileSync('devices.html','utf8');
  const source=readFileSync('farm-device.js','utf8');
  const ha='http://homeassistant.tail27954d.ts.net/local/sungam-cctv.html';
  for(const [status,apps,allowed] of [['active',['cctv'],true],['active',[],false],['pending',['cctv'],false],['revoked',['cctv'],false]]){
    const nodes={};
    for(const [tag,id] of html.matchAll(/<[^>]+ id="([^"]+)"[^>]*>/g))
      nodes[id]={hidden:tag.includes(' hidden'),href:tag.match(/href="([^"]+)"/)?.[1]};
    const calls=[],redirects=[];
    const window={FarmSession:{user:async()=>({uid:'test',getIdToken:async()=>'fixture'})}};
    window.parent=window;
    const req=result=>{const r={result};queueMicrotask(()=>r.onsuccess());return r};
    vm.runInNewContext(source,{window,document:{getElementById:id=>nodes[id]},navigator:{userAgent:'Chrome'},
      location:{pathname:'/devices.html',search:'?view=cctv&next=https://example.invalid',origin:'https://sungamfarm.netlify.app',replace:v=>redirects.push(v)},
      URLSearchParams,TextEncoder,btoa,indexedDB:{open:()=>req({transaction:()=>({objectStore:()=>({get:()=>req({})})}),close(){}})},
      crypto:{subtle:{exportKey:async()=>new ArrayBuffer(0),sign:async()=>new ArrayBuffer(0)}},
      fetch:async(url,options)=>{
        const {action}=JSON.parse(options.body);
        calls.push(action);
        return {ok:true,json:async()=>({nonce:'nonce',uid:'test',fingerprint:'a'.repeat(64),apps,status,requested:Date.now()})};
      }
    });
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(calls,['challenge','login']);
    assert.deepEqual(redirects,allowed?[ha]:[]);
  }
});
test('viewer rejects non-tailnet clients, unlisted cameras and invalid grants; rechecks open streams',async t=>{
  assert.ok(tailnet('100.71.1.2'));assert.ok(!tailnet('192.168.1.1'));assert.ok(!tailnet('100.128.1.1'));
  assert.throws(()=>parseCameras('room=../camera'));
  let allowed=false,revoked=false,received=0;
  const ticket='t'.repeat(43);
  const srv=viewer({cameras:parseCameras('시험=camera.room'),token:'only-fixture',ttl:70,
    allowed:()=>allowed,verify:async(action,code)=>action==='exchange'?code===ticket?{grant:'grant'}:null:{active:!revoked},
    read:async(url,options)=>{
      assert.equal(url,'http://supervisor/core/api/camera_proxy_stream/camera.room');
      assert.equal(options.headers.Authorization,'Bearer only-fixture');received++;
      const stream=new ReadableStream({start(c){
        c.enqueue(Uint8Array.from([255,216,255,217]));
        options.signal.addEventListener('abort',()=>c.close());
      }});
      return new Response(stream,{headers:{'Content-Type':'multipart/x-mixed-replace;boundary=frame'}});
    }});
  srv.listen(0,'127.0.0.1');await once(srv,'listening');
  t.after(()=>{srv.closeAllConnections();srv.close()});
  const call=(path,body,origin='http://'+host)=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:srv.address().port,path,method:'POST',headers:{Host:host,Origin:origin,'Content-Type':'application/json'}},res=>{
      const chunks=[];
      const finish=()=>resolve({status:res.statusCode,body:Buffer.concat(chunks)});
      res.on('data',c=>{chunks.push(c);if(path==='/live')revoked=true});
      res.on('end',finish);res.on('aborted',finish);
    });req.setTimeout(2500,()=>req.destroy(Error('stream did not stop')));req.on('error',reject);req.end(JSON.stringify(body));
  });
  assert.equal((await call('/open',{ticket})).status,403);allowed=true;
  assert.equal((await call('/open',{ticket},'https://other.invalid')).status,403);
  assert.equal((await call('/open',{ticket:'bad'})).status,403);
  const open=await call('/open',{ticket});assert.equal(open.status,200);
  assert.doesNotMatch(open.body.toString(),/only-fixture|camera.room|grant/);
  const {id}=JSON.parse(open.body);
  assert.equal((await call('/live',{id,index:5})).status,404);
  assert.equal((await call('/live',{id,index:0})).body.length,4);
  assert.equal((await call('/live',{id,index:0})).status,403);
  assert.equal(received,1);
});
