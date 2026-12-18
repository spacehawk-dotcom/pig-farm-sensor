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

test('compact pump and independent mixer indicator',()=>{
  const {elements:e,send,events,now,advance}=fixture();
  const pump='facility_logs/well_pump', mixer='facility_logs/mixer02';
  const current={available:true,current:4.1,unit:'A',observedAt:now};
  send(pump,current);
  send(mixer,{status:'ok',observedAt:now});
  assert.equal(e['pump-status-text'].textContent,'4.1A');
  assert.equal(e['mixer-status'].dataset.state,'ok');
  send(pump,{...current,current:0});
  assert.equal(e['pump-status-text'].textContent,'0A');
  assert.equal(e['pump-status'].dataset.state,'zero');
  send(mixer,{status:'alert',observedAt:now});
  assert.equal(e['mixer-status'].dataset.state,'alert');
  events[pump].fail();
  assert.equal(e['pump-status-text'].textContent,'—');
  assert.equal(e['mixer-status'].dataset.state,'alert');
  send(pump,current);
  events[mixer].fail();
  assert.equal(e['mixer-status'].dataset.state,'unavailable');
  assert.equal(e['pump-status-text'].textContent,'4.1A');
  for (const record of [null,{}, {status:'ok',observedAt:now+60000},{status:'unknown',observedAt:now}]) {
    send(mixer,record);
    assert.equal(e['mixer-status'].dataset.state,'unavailable');
  }
  send(mixer,{status:'ok',observedAt:now});
  send('.info/connected',false);
  assert.equal(e['pump-status-text'].textContent,'—');
  assert.equal(e['mixer-status'].dataset.state,'unavailable');
  send('.info/connected',true);
  assert.equal(e['mixer-status'].dataset.state,'ok');
  advance(180000);
  assert.equal(e['mixer-status'].dataset.state,'unavailable');
  assert.equal(e['pump-status-text'].textContent,'4.1A');
  advance(240000);
  assert.equal(e['pump-status-text'].textContent,'—');
});
