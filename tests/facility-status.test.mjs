import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function fixture() {
  const elements = {}, events = {};
  let tick, time = 1700000000000;
  const window = {
    document: {
      getElementById(id) {
        return elements[id] ??= {dataset:{}, setAttribute(key,value){ this[key]=value; }};
      },
      addEventListener() {}
    },
    setInterval(fn) { tick = fn; }
  };
  vm.runInNewContext(readFileSync(new URL('../pump-status.js',import.meta.url),'utf8'),{window,Date:{now:()=>time}});
  const db = {ref(path){return {on(_,read,fail){events[path]={read,fail};}};}};
  window.FarmPumpStatus.start(db);
  function send(path,value){ events[path].read({val:()=>value}); }
  send('.info/connected',true);
  return {elements, events, send, now:time, advance(ms){time+=ms;tick();}};
}

test('pump and mixer links share the same light without a numeric readout',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  for(const id of ['pump-status','mixer-status']){
    const link=html.match(new RegExp('<a id="'+id+'"[^>]*>[\\s\\S]*?</a>'))[0];
    assert.match(link,/sungam-facilities\.html/);
    assert.match(link,/class="facility-light"/);
  }
  assert.doesNotMatch(html,/pump-status-text/);
});

test('independent pump and mixer lights, connection and expiry',()=>{
  const {elements:e,send,events,now,advance}=fixture();
  const pump='facility_logs/well_pump', mixer='facility_logs/mixer02';
  const current={available:true,current:4.1,unit:'A',observedAt:now};
  send(pump,current);
  send(mixer,{status:'ok',observedAt:now});
  assert.equal(e['pump-status'].dataset.state,'ok');
  assert.match(e['pump-status']['aria-label'],/심정펌프 전류 감지/);
  assert.doesNotMatch(e['pump-status'].title,/\d/);
  assert.equal(e['mixer-status'].dataset.state,'ok');
  send(pump,{...current,current:0});
  assert.match(e['pump-status']['aria-label'],/전류 없음/);
  assert.equal(e['pump-status'].dataset.state,'zero');
  send(mixer,{status:'alert',observedAt:now});
  assert.equal(e['mixer-status'].dataset.state,'alert');
  events[pump].fail();
  assert.equal(e['pump-status'].dataset.state,'unavailable');
  assert.equal(e['mixer-status'].dataset.state,'alert');
  send(pump,current);
  events[mixer].fail();
  assert.equal(e['mixer-status'].dataset.state,'unavailable');
  assert.equal(e['pump-status'].dataset.state,'ok');
  for (const record of [null,{}, {status:'ok',observedAt:now+60000},{status:'unknown',observedAt:now}]) {
    send(mixer,record);
    assert.equal(e['mixer-status'].dataset.state,'unavailable');
  }
  send(mixer,{status:'ok',observedAt:now});
  send('.info/connected',false);
  assert.equal(e['pump-status'].dataset.state,'unavailable');
  assert.equal(e['mixer-status'].dataset.state,'unavailable');
  send('.info/connected',true);
  assert.equal(e['mixer-status'].dataset.state,'ok');
  advance(180000);
  assert.equal(e['mixer-status'].dataset.state,'unavailable');
  assert.equal(e['pump-status'].dataset.state,'ok');
  advance(240000);
  assert.equal(e['pump-status'].dataset.state,'unavailable');
  assert.match(e['pump-status'].title,/수신 지연/);
  assert.equal(e['pump-status-text'],undefined);
});

test('missing or invalid pump measurements are never zero-current alerts',()=>{
  const {elements:e,send,now}=fixture();
  const sendPump=value=>send('facility_logs/well_pump',{unit:'A',observedAt:now,available:true,...value});
  for(const current of [null,undefined,'',false,'NaN',-1]){
    sendPump({current});
    assert.equal(e['pump-status'].dataset.state,'unavailable');
  }
  sendPump({current:0,available:false});
  assert.equal(e['pump-status'].dataset.state,'unavailable');
  sendPump({current:'0.0'});
  assert.equal(e['pump-status'].dataset.state,'zero');
  sendPump({current:5.3});
  assert.equal(e['pump-status'].dataset.state,'ok');
});
