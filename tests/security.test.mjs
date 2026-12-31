import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync, mkdtempSync,cpSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import collect from '../netlify/functions/app.mjs';
import {closeMonth} from '../netlify/functions/trace-monthly.mjs';
import source from '../trace-source.js';
const root=fileURLToPath(new URL('../',import.meta.url));
const text=name=>readFileSync(join(root,name),'utf8');

test('legacy sensor function does not execute on unauthenticated or misconfigured requests',async()=>{
  const saved=process.env.SENSOR_COLLECTOR_KEY;
  const post=()=>new Request('https://example.invalid/',{method:'POST'});
  try {
    delete process.env.SENSOR_COLLECTOR_KEY;
    assert.equal((await collect(new Request('https://example.invalid/'))).status,405);
    assert.equal((await collect(post())).status,503);
    process.env.SENSOR_COLLECTOR_KEY='example-test-only-value-not-a-live-secret';
    assert.equal((await collect(post())).status,401);
  }finally{
    if(saved===undefined)delete process.env.SENSOR_COLLECTOR_KEY;
    else process.env.SENSOR_COLLECTOR_KEY=saved;
  }
});

test('feeders and trace share one login, send no token to other origins and refuse redirects',async()=>{
  const calls=[];
  let signIns=0;
  const auth={onAuthStateChanged(fn){queueMicrotask(fn);return ()=>{};},
    async signInAnonymously(){
      signIns++;
      this.currentUser={getIdToken:async()=>'local-fixture'};
      return {user:this.currentUser};
    }};
  const app={auth:()=>auth,options:{projectId:'sungamfarm'}};
  const window={firebase:{apps:[app],app:()=>app}};
  vm.runInNewContext(text('farm-session.js'),{window,location:{origin:'https://example.invalid'},Headers,URL,
    fetch:(u,init)=>calls.push([u,init])});
  const {request}=window.FarmSession;
  await Promise.all([request('/.netlify/functions/feeders?action=history'),request(source.farm+':runQuery',{method:'POST',headers:{'Content-Type':'application/json'}})]);
  await assert.rejects(request('https://other.invalid/.netlify/functions/feeders'));
  await assert.rejects(request('/.netlify/functions/app'));
  assert.equal(signIns,1);
  assert.equal(calls.length,2);
  const [,query]=calls.find(([url])=>url.href===source.farm+':runQuery');
  assert.equal(query.headers.get('Content-Type'),'application/json');
  for(const [url,init] of calls){
    assert.equal(init.headers.get('authorization'),'Bearer local-fixture');
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
    assert.ok(!url.href.includes('local-fixture'));
  }
});

test('month close uses the injected server transport for every farm query',async()=>{
  let reads=0;
  const request=async(url,init)=>{
    if(url.endsWith('/trace_months/2026-12'))return {ok:false,status:404};
    assert.equal(url,source.farm+':runQuery');
    assert.equal(JSON.parse(init.body).readTime,'2026-12-31T14:59:59.999999Z');
    reads++;
    return {ok:true,json:async()=>[]};
  };
  await assert.rejects(closeMonth(new Date('2026-12-31T15:02Z'),undefined,request),/Incomplete inventory/);
  assert.equal(reads,7);
});

test('stored notes remain text and identifiers are limited in inline controls',()=>{
  const html=text('index.html');
  const code=html.slice(html.indexOf('function farmText('),html.indexOf('function showAccessError('));
  const ctx=vm.createContext({});
  vm.runInContext(code,ctx);
  assert.equal(ctx.farmText('A & B <입식> "7"'), 'A &amp; B &lt;입식&gt; &quot;7&quot;');
  assert.equal(ctx.farmKey('A_7-1'),'A_7-1');
  assert.equal(ctx.farmKey("A'B"),'');
  assert.equal((html.match(/farmText\((?:b|summary)\.memo/g)||[]).length,4);
});

test('all local HTML dependencies are published and private files stay outside the web root',()=>{
  const work=mkdtempSync(join(tmpdir(),'sungam-build-'));
  try{
    for(const name of readdirSync(root).filter(n=>/\.(html|js|css|svg|rules|json)$/.test(n)))
      cpSync(join(root,name),join(work,name));
    for(let n=0;n<2;n++)execFileSync(process.execPath,[join(root,'security/build-public.mjs')],{cwd:work});
    const files=readdirSync(join(work,'farm-public'));
    assert.ok(!files.some(n=>/\.(rules|json|xlsx|py|cjs)$/.test(n)));
    for(const file of files.filter(n=>n.endsWith('.html'))){
      for(const [,asset] of text(file).matchAll(/(?:src|href)=["']\/?([\w.-]+\.(?:js|css|html|svg))(?:[?#"'])/g))
        assert.ok(files.includes(asset),file+' needs '+asset);
    }
  }finally{rmSync(work,{recursive:true,force:true});}
});
