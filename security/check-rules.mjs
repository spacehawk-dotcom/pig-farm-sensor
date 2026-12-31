import {checkFlow} from './device-flow.mjs';
import {mergeLease} from '../netlify/functions/lib/device-access.mjs';
// Only connect to disposable local emulators. Never pass a production project.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const sdk = createRequire(resolve(process.argv[2] || '.', 'package.json'));
const {initializeTestEnvironment,assertFails,assertSucceeds} = sdk('@firebase/rules-unit-testing');
const {setLogLevel} = sdk('firebase/firestore');
setLogLevel('silent');
const rules = name => readFileSync(new URL('../'+name,import.meta.url),'utf8');
const strict = process.argv.includes('--strict');
const env = await initializeTestEnvironment({
  projectId:'demo-sungam-access',
  firestore:{host:'127.0.0.1',port:18781,rules:rules(strict?'security/firestore.strict.rules':'firestore.rules')},
  database:{host:'127.0.0.1',port:18782,rules:rules(strict?'security/database.strict.json':'database.rules.json')}
});
let allowed=0,denied=0;
const yes=async p=>{const r=await assertSucceeds(p);allowed++;return r;};
const no=async p=>{await assertFails(p);denied++;};
try {
  await env.clearFirestore();
  await env.clearDatabase();
  if(!strict) {
    const guest=env.unauthenticatedContext(), client=env.authenticatedContext('legacy-phone',{firebase:{sign_in_provider:'anonymous'}});
    const db=client.firestore(), raw=guest.firestore(), farm='farms/sungamfarm/', room=farm+'grower/batch_7';
    await yes(db.doc(room).set({id:7,status:'active',penDetails:[7,8]}));
    await yes(raw.doc(room).get());
    for (const collection of ['sows','grower','weaning','stocks','weaning_records','shipments','feed_orders']) {
      await yes(raw.collection(farm+collection).get());
    }
    await yes(db.doc(room).update({memo:'updated'}));
    await yes(db.doc(farm+'weaning/batch_3').set({id:3}));
    await yes(db.doc(farm+'sows/test').set({sowNo:'1'}));
    await no(raw.doc(farm+'sows/test').delete());
    await no(raw.doc(farm+'settings/main').set({n:1}));
    await no(raw.doc(farm+'shipment_summaries/2026-12-01').set({memo:'invalid'}));
    await no(raw.doc(room).update({penDetails:[0]}));
    await no(raw.doc(room).delete());
    await no(db.doc(room).delete());
    await no(raw.doc(farm+'farmMemos/test').get());
    await no(db.doc('winch_server_locks/ha_local_status').get());
    await no(raw.doc('unexpected/path').set({x:1}));
    await yes(db.doc(farm+'farmMemos/note').set({memo:'test'}));
    await yes(db.doc(room+'/transfer_records/1').set({count:1}));
    await yes(db.doc(room+'/batch_changes/1').set({at:10}));
    await yes(db.doc(room+'/ventilation_setting_history/legacy').set({settings:{}}));
    await yes(db.doc(farm+'ventilation_cycles/d/temperature_days/day').set({samples:{}}));
    await yes(db.doc(farm+'ventilation_cycle_state/c').set({activeId:'d'}));
    await yes(db.doc(farm+'ventilation_records/r').set({room:'sample'}));
    await no(raw.doc(farm+'ventilation_records/r').delete());
    const mirror=raw.doc(room+'/ventilation_setting_history/kunok_a');
    const report={id:'kunok_a',batch:7,kind:'kunok',source:'direct_lan',channels:{'1':{temperature:25}},createdAt:100};
    await yes(mirror.set(report));
    await yes(mirror.set({...report,batch:'7',status:'device_confirmed'}));
    await no(mirror.delete());
    await yes(raw.doc(farm+'kunok_review/coefficients').set({syncedAt:123,batch_7:0.3}));
    await no(raw.doc(farm+'kunok_review/coefficients').set({other:1}));
    await yes(raw.doc(farm+'trace_months/2026-12').get());
    await yes(raw.doc(farm+'trace_months/2026-12').set({report:'{}',readTime:new Date()}));
    await no(raw.doc(farm+'trace_months/2026-12').update({report:'bad'}));
    await yes(raw.doc(farm+'history/2026-12-01').get());
    await yes(raw.doc('pig_onepass_batches/BATCH-123').set({id:'BATCH-123',date:'2026-12-01',details:[]}));
    const r=client.database(),p=guest.database(),row={temp:22,humi:65,timestamp:'now'};
    const rooms=Object.fromEntries(Array.from({length:7},(_,i)=>['육성_'+(i+1)+'배치',{...row,temperatureSource:'kunok-ch1'}]));
    await yes(r.ref('sensor_logs').set(rooms));
    await yes(r.ref('sensor_logs').update({'육성_7배치':row}));
    await yes(p.ref('sensor_logs').update({'외부온도':row,'이유_1배치':row}));
    await no(p.ref('sensor_logs/육성_7배치').set(row));
    await no(p.ref('sensor_logs').remove());
    await no(r.ref('sensor_logs').remove());
    await yes(p.ref('sensor_logs').once('value'));
    const key='history_logs/1798590543456';
    await yes(r.ref(key).set(rooms));
    await yes(p.ref('history_logs/1798590543457').set({'외부온도':row,'이유_1배치':row}));
    await no(p.ref(key).remove());
    await no(r.ref(key).set(rooms));
    await no(p.ref('history_logs').once('value'));
    await yes(r.ref('history_logs').limitToLast(4320).once('value'));
    await yes(r.ref('facility_logs/water_pumps').set({observedAt:123}));
    await no(p.ref('facility_logs/water_pumps').set({observedAt:123}));
    await yes(p.ref('winch_local_wakeup').once('value'));
    await no(p.ref('winch_local_wakeup/1').set({id:1}));
    await no(r.ref('unexpected').set({id:1}));
    await no(p.ref('/').once('value'));
    // Registration is live before enforcement. Neither legacy user may see or alter its records.
    for (const who of [guest,client]){
      const old=who.firestore();
      for (const path of ['sungam_devices/legacy-phone','sungam_security/owner','sungam_challenges/legacy-phone']){
        await no(old.doc(path).get());
        await no(old.doc(path).set({uid:'legacy-phone',status:'active'}));
      }
      await no(old.collection('sungam_devices').get());
      await no(who.database().ref('sungam_device_leases/legacy-phone').set({until:Date.now()+50000}));
      await no(who.database().ref('sungam_device_leases/legacy-phone').once('value'));
    }
  } else {
  const user = role => env.authenticatedContext('test-'+role,{sungamRole:role});
  const phone=uid=>env.authenticatedContext(uid,{firebase:{sign_in_provider:'anonymous'}});
  const op=phone('computer'), owner=phone('phone'), ha=user('kunok'), sensor=user('telemetry');
  const seed=async(uid,status,until)=>env.withSecurityRulesDisabled(async c=>{
    await c.firestore().doc('sungam_devices/'+uid).set({status,until});
    await c.database().ref('sungam_device_leases/'+uid).set({until:status==='active'?until:0});
  });
  const future=Date.now()+600000;
  await seed('phone','active',future);
  await seed('computer','active',future);
  await seed('pending','pending',future);
  await seed('expired','active',Date.now()-1000);
  await seed('revoked','revoked',0);
  const guests=[env.unauthenticatedContext(),phone('unregistered'),phone('pending'),phone('expired'),phone('revoked'),user('operator'),user('viewer')];
  const farm='farms/sungamfarm/', b=farm+'grower/batch_7', history=b+'/ventilation_setting_history/';
  const db=op.firestore();
  const reading={id:7,status:'active',penDetails:[10,12],penDates:['2026-10-01','2026-10-01']};
  await yes(db.doc(b).set(reading));
  await yes(db.doc(b).update({memo:'test'}));
  await yes(db.doc(farm+'weaning/batch_5').set({id:5}));
  await yes(db.doc(b+'/transfer_records/transfer1').set({count:2}));
  await yes(db.doc(b+'/batch_changes/a').set({at:1}));
  await yes(db.doc(history+'saved').set({id:'saved',settings:{}}));
  const journal={id:'kunok_1',batch:7,kind:'kunok',source:'direct_lan',createdAt:100,channels:{'1':{temperature:24}},status:'sent'};
  await yes(ha.firestore().doc(history+journal.id).set(journal));
  await yes(ha.firestore().doc(history+journal.id).update({status:'device_confirmed'}));
  await yes(ha.firestore().doc(farm+'kunok_review/coefficients').set({syncedAt:123}));
  assert.equal((await yes(ha.firestore().doc(b).get())).data().id,7);
  await yes(owner.firestore().collection(farm+'grower').get());
  await yes(owner.firestore().collection(history.slice(0,-1)).orderBy('createdAt').limit(20).get());
  await yes(db.doc('pig_onepass_batches/a').set({count:3}));
  await yes(db.doc(farm+'trace_months/2026-12').set({report:'{}',recoveredAt:new Date()}));
  await no(db.doc(farm+'trace_months/2026-12').update({report:'changed'}));
  await no(db.doc(history+journal.id).set(journal));
  await no(db.doc(history+'fake').set({...journal,id:'fake',settings:{}}));
  await no(ha.firestore().doc(history+'kunok_2').set({...journal,id:'kunok_2',batch:3}));
  await no(ha.firestore().collection(farm+'grower').get());
  for(const who of [...guests,sensor,ha])await no(who.firestore().doc(b).update({penDetails:[0]}));
  for(const who of [...guests,sensor])await no(who.firestore().doc(b).get());
  for(const path of ['farms/other/grower/batch_1','winch_server_locks/feeder_monitor_report','users/x','farms/sungamfarm/private/x']){
    await no(db.doc(path).get());
    await no(db.doc(path).set({test:1}));
  }
  const sensorDb=sensor.database(), live='sensor_logs', log='history_logs/1798300000000', pump='facility_logs/water_pumps';
  await yes(sensorDb.ref(live).set({room:{temp:21}}));
  await yes(sensorDb.ref(live).update({room:{temp:22}}));
  await yes(sensorDb.ref(log).set({room:{temp:22}}));
  await no(sensorDb.ref(log).set({room:{temp:23}}));
  await no(sensorDb.ref(log).remove());
  await yes(sensorDb.ref(pump).set({observedAt:123}));
  await yes(op.database().ref(live).once('value'));
  await yes(owner.database().ref('history_logs').limitToLast(5).once('value'));
  await yes(owner.database().ref(pump).once('value'));
  for(const who of [...guests,op,owner,ha])await no(who.database().ref(live+'/room').set({temp:24}));
  for(const who of [...guests,ha])await no(who.database().ref(live).once('value'));
  await no(sensorDb.ref('facility_logs/other').set({test:1}));
  await no(op.database().ref('/').once('value'));
  await yes(owner.firestore().doc(b).update({memo:'ok'}));
  for(const who of [op,owner,phone('unregistered')]){
    for(const path of ['sungam_devices/computer','sungam_security/owner','sungam_challenges/phone']){
      await no(who.firestore().doc(path).get());
      await no(who.firestore().doc(path).set({status:'active',until:future}));
    }
    await no(who.database().ref('sungam_device_leases/computer').set({until:future}));
    await no(who.database().ref('sungam_device_leases/computer').once('value'));
  }
  await env.withSecurityRulesDisabled(async admin=>{
    const rtdb=admin.database();
    await checkFlow(admin.firestore(),async (uid,lease)=>{
      const r=await rtdb.ref('sungam_device_leases/'+uid).transaction(prev=>mergeLease(prev,lease));
      return r.snapshot.val();
    },async phase=>{
      const pc=phone('flow-pc'), ref=pc.firestore().doc(b), sensor=pc.database().ref(live);
      const check=phase==='active'?yes:no;
      await check(ref.get({source:'server'}));
      await check(ref.update({memo:'flow'}));
      await check(sensor.once('value'));
    });
  });
  await seed('computer','revoked',0);
  await no(op.firestore().doc(b).get({source:'server'}));
  await no(op.firestore().doc(b).update({memo:'denied'}));
  await no(phone('computer').database().ref(live).once('value'));
  await yes(owner.firestore().doc(b).get({source:'server'}));
  }
  console.log(strict?'STRICT PASS':'STAGE 1 PASS', {allowed,denied});
} finally { await env.cleanup(); }
