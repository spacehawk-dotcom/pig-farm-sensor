import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import FeedWeights from '../feed-weights.js';
import feeder from '../feeder-sows.js';
import source from '../trace-source.js';

const read = name => readFileSync(new URL('../'+name,import.meta.url),'utf8').replace(/\r/g,'');
function part(name, start, end) {
    const text = read(name), i = text.indexOf(start), j = text.indexOf(end,i+1);
    assert.ok(i >= 0 && j > i, start);
    return text.slice(i,j);
}
function listener() {
    return {onSnapshot(options, send, error) {
        assert.equal(options.includeMetadataChanges,true);
        Object.assign(this,{send,error});
        return () => {this.stopped = true;};
    }};
}
function snapshot(data, fromCache=false) {
    return {metadata:{fromCache},docs:Object.entries(data).map(([id,row])=>({id,data:()=>row}))};
}

test('feed calendar waits for both dates, deduplicates deliveries and retains legacy bag counts',()=>{
    const ctx = vm.createContext({FeedWeights});
    vm.runInContext(read('farm-reads.js'),ctx);
    const {calendar,watch,orders} = ctx.FarmReads;
    const filters = [], ref={where(...args){filters.push(args);return this;}};
    calendar(ref,2026,11);
    assert.deepEqual(filters, ['date','deliveryDate'].flatMap(field=>[
        [field,'>=','2026-12-01'],[field,'<','2027-01-01']
    ]));
    const a=listener(), b=listener(), changes=[];
    const stop=watch([a,b],rows=>changes.push(orders(rows)),assert.fail);
    const common={date:'2026-12-05',deliveryDate:'2026-12-10',bulkBin:'지대 스페셜플러스',quantity:0.2};
    a.send(snapshot({common,legacy:{date:'2026-12-01',quantity:1}}));
    b.send(snapshot({},true));
    assert.equal(changes.length,0);
    b.send(snapshot({common,older:{date:'2026-11-23',deliveryDate:'2026-12-01',quantity:2}}));
    assert.equal(changes[0].length,3);
    assert.equal(changes[0][0].quantity,0.1);
    assert.equal(common.quantity,0.2);
    b.send(snapshot({common}));
    assert.equal(changes[1].length,2);
    stop();
    b.send(snapshot({}));
    assert.ok(a.stopped && b.stopped);
    assert.equal(changes.length,2);
});

test('a failed group releases all listeners and never publishes partial totals',()=>{
    const ctx=vm.createContext({});
    vm.runInContext(read('farm-reads.js'),ctx);
    const a=listener(), b=listener();
    let errors=0;
    ctx.FarmReads.watch([a,b],assert.fail,()=>errors++);
    a.send(snapshot({}));
    b.error(new Error('offline'));
    b.send(snapshot({}));
    assert.equal(errors,1);
    assert.ok(a.stopped && b.stopped);
});

test('feeder summary preserves duplicate parity checks, birth and due dates and read-only fallback',()=>{
    const ctx=vm.createContext({});
    vm.runInContext(read('sow-overview.js'),ctx);
    const sow = {sowNo:'101',parity:2,history:[{parity:6},{parity:5},{parity:4},
        {parity:2,date:'2026-02-01',expDate:'2026-02-02'}]};
    for (const duplicate of [false,true]) {
        if (duplicate) sow.history.push({parity:2,date:'2026-02-04',expDate:'2026-02-03'});
        const row=ctx.SowOverview.project(sow);
        const summary={...row,history:[...row.history,...row.olderDates]};
        assert.deepEqual(feeder.index([summary]),feeder.index([sow]));
    }
    let fallback=0;
    const ref=listener(), collection={parent:{collection:()=>({doc:()=>ref})},get:assert.fail};
    ctx.SowOverview.watch(collection,assert.fail,()=>fallback++,{readOnly:true});
    ref.send({metadata:{},data:()=>({day:'2020-01-01',rows:{}})});
    assert.ok(ref.stopped);
    assert.equal(fallback,1);
});

test('trace comparison bounds weaning IDs across New Year, leaving unbounded month close unchanged',async()=>{
    for(const range of [{from:'2026-12-01',until:'2027-02-01'},null]) {
        let q;
        await assert.rejects(source.load(undefined,range,async(url,init)=>{
            const {structuredQuery}=JSON.parse(init.body);
            if (structuredQuery.from[0].collectionId==='weaning_records') q=structuredQuery;
            return {ok:true,json:async()=>[]};
        }),/Incomplete inventory/);
        if(!range) {assert.equal(q.where,undefined);continue;}
        const branches=q.where.compositeFilter.filters;
        const accepts = id => branches.some(b=>{
            const [lo,hi]=b.compositeFilter.filters.map(f=>f.fieldFilter.value.referenceValue.split('/').pop());
            return lo<=id && id<hi;
        });
        for(const id of ['2026-12-31','2027-01-01','2027.1.9','2027-1-29']) assert.ok(accepts(id));
        for(const id of ['2026-11-30','2027-02-01','2027-10-01']) assert.ok(!accepts(id));
    }
});

test('temperature reuses recent readings and fetches a full day only for truncated data',()=>{
    let extra, timer, released=false;
    const ctx=vm.createContext({
        document:{addEventListener(){},getElementById(){return {};}},
        setTimeout(fn){timer=fn;},clearTimeout(){},renderAllBatchesSummary(){},
        query(){},ref(){},orderByKey(){},startAt(){},endAt(){},rtdb:{},
        onValue(q,send){extra=send;return ()=>{released=true;};}
    });
    vm.runInContext('let dailySensorHistoryMap = {};'+part('temp.html','function getKoreanDayBounds','function startSensorDataSync'),ctx);
    const sync=ctx.startDailyTemperatureSync();
    const day=ctx.getKoreanDayBounds().start;
    const snap=(size, times)=>({size,forEach:f=>times.some((time,i)=>f({key:String(time),val:()=>({A:{temp:i}})}))});
    const count=()=>vm.runInContext('dailySensorHistoryMap.A?.length || 0',ctx);
    sync(snap(3,[day-1,day,day+1]));
    assert.equal(count(),2);
    sync(snap(4320,[day-1,day]));
    assert.equal(count(),1);
    assert.equal(extra,undefined);
    sync(snap(4320,[day+1]));
    assert.equal(count(),0);
    extra(snap(3,[day,day+1,day+2]));
    assert.equal(count(),3);
    vm.runInContext('Date.now=()=>'+(day+86400001),ctx);
    timer();
    assert.ok(released);
    assert.equal(count(),0);
});

test('onepass upload tab reads no history, detail tabs share one live stream and ignore partial first cache',()=>{
    const query=listener(), calls=[];
    const ctx=vm.createContext({
        document:{getElementById:()=>({classList:{toggle(){},remove(){} }}),querySelectorAll:()=>[]},
        window:{},setTimeout(){},clearTimeout(){},updateDbBadge(){},saveHistoryToStorage(){},syncDatabaseUI(){},
        STATE:{database:[{id:'local'}]},db:{collection(name){calls.push(name);return query;}}
    });
    vm.runInContext(part('onepass.html','let firestoreDB = null;','async function initApp()')+
        part('onepass.html','function setupFirestoreListener()', 'function updateDbBadge(')+
        part('onepass.html','function switchTab(tabId)', 'function saveFormulaSettings()')+
        'firestoreDB=db;',ctx);
    ctx.switchTab('upload');
    assert.equal(calls.length,0);
    ctx.switchTab('history');
    ctx.switchTab('dashboard');
    assert.deepEqual(calls,['pig_onepass_batches']);
    query.send(snapshot({},true));
    assert.equal(ctx.STATE.database[0].id,'local');
    query.send({metadata:{fromCache:false},forEach:f=>f({data:()=>({id:'live'})})});
    assert.equal(ctx.STATE.database[0].id,'live');
});

