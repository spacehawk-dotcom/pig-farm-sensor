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

test('one light combines the well and both lines, prioritizes alarms and links to the affected pump',()=>{
  const {elements:e,send,events,advance,now}=fixture();
  const path='facility_logs/water_pumps', light=e['pump-status'];
  const well={observedAt:now,available:true,unit:'A',current:4.3};
  send('facility_logs/well_pump',well);
  assert.equal(light.dataset.state,'unavailable');
  send(path,{observedAt:now,grower:'idle',production:'idle'});
  assert.equal(light.dataset.state,'ok');
  send(path,{observedAt:now,grower:'idle',production:'alert'});
  assert.equal(light.dataset.state,'alert');
  assert.match(light.title,/생산.*0A.*30분 이상/);
  assert.equal(light.hash,'#production-pump-title');
  events['facility_logs/well_pump'].fail();
  assert.equal(light.dataset.state,'alert');
  assert.equal(light.hash,'#production-pump-title');
  send(path,{observedAt:now,grower:'alert',production:'alert'});
  assert.match(light.title,/육성.*생산/);
  assert.equal(light.hash,'#grower-pump-title');
  send('facility_logs/well_pump',well);
  advance(180000);
  assert.equal(light.dataset.state,'unavailable');
  send(path,{observedAt:now+180000,grower:'alert',production:'ok'});
  assert.equal(light.dataset.state,'alert');
  assert.equal(light.hash,'#grower-pump-title');
  send(path,{observedAt:now+180000,grower:'ok'});
  assert.equal(light.dataset.state,'unavailable');
  assert.equal(light.hash,'#production-pump-title');
  send(path,{observedAt:now+180000,grower:'ok',production:'ok'});
  assert.equal(light.dataset.state,'ok');
  assert.equal(light.hash,'#pump-title');
  events[path].fail();
  assert.equal(light.dataset.state,'unavailable');
  send('facility_logs/well_pump',{...well,current:0});
  assert.equal(light.dataset.state,'zero');
  assert.equal(light.hash,'#pump-title');
});

test('pump and mixer links share the same light without a numeric readout',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const header=html.split('<div class="farm-live-links">')[1].split('</div>')[0];
  assert.equal(header.match(/class="farm-live-link"/g).length,3);
  assert.equal(header.match(/class="facility-light"/g).length,2);
  assert.match(header,/CCTV[\s\S]*급수펌프[\s\S]*기액02/);
  assert.doesNotMatch(header,/grower-water-status|production-water-status|심정펌프/);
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
  send('facility_logs/water_pumps',{observedAt:now,grower:'ok',production:'ok'});
  send(pump,current);
  send(mixer,{status:'ok',observedAt:now});
  assert.equal(e['pump-status'].dataset.state,'ok');
  assert.match(e['pump-status']['aria-label'],/급수펌프 경고 없음/);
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
  assert.equal(e['pump-status'].dataset.state,'unavailable');
  send('facility_logs/water_pumps',{observedAt:now+180000,grower:'idle',production:'ok'});
  assert.equal(e['pump-status'].dataset.state,'ok');
  advance(240000);
  assert.equal(e['pump-status'].dataset.state,'unavailable');
  assert.match(e['pump-status'].title,/수신 지연/);
  assert.equal(e['pump-status-text'],undefined);
});

test('missing or invalid pump measurements are never zero-current alerts',()=>{
  const {elements:e,send,now}=fixture();
  send('facility_logs/water_pumps',{observedAt:now,grower:'ok',production:'ok'});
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
