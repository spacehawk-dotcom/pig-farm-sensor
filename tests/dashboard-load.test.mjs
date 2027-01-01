import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../'+name, import.meta.url),'utf8');
const source = read('index.html').match(/<script>([\s\S]*?)<\/script>/)[1];

function dashboard() {
    const queries = [], reads = [];
    const snapshot = (docs, cached=false) => ({
        docs:docs.map(([id,data]) => ({id,data:()=>data})), size:docs.length,
        metadata:{fromCache:cached,hasPendingWrites:false}
    });
    function query(path) {
        return {
            path, doc(id){return query(path+'/'+id);},
            where(...args){this.filter=args;return this;},
            orderBy(){return this;},limit(n){this.size=n;return this;},
            onSnapshot(_,next) {
                this.send=(docs,cached)=>next(snapshot(docs,cached));
                queries.push(this);
                return ()=>{this.stopped=true;};
            },
            async get() {reads.push(path);return {data:()=>({count:10})};}
        };
    }
    const db={collection:query,doc:query,enablePersistence:async()=>{}};
    const context=vm.createContext({
        document:{getElementById:()=>({innerHTML:''})}, console, setInterval(){},
        firebase:{initializeApp(){},auth(){return {};},database(){return {};},
            firestore:Object.assign(()=>db,{FieldPath:{documentId:()=>'id'}})},
        BatchLiveTemperature:{start(){}},
    });
    context.window=context;
    const run=code=>vm.runInContext(code,context);
    run(read('sow-overview.js'));
    run(source);
    run(`
        renderManualWeaning=renderRecentShipments=renderDailyAccidents=renderStocks=
        renderAlertSows=renderExpectedFarrowing=renderWeeklyNursing=()=>{};
        SowOverview.watch=()=>{window.summary=true;return ()=>{window.summary=false}};
        utils.getTodayStr=()=> '2026-05-31';
    `);
    return {queries,reads,run,context};
}

test('initial subscriptions omit historical records, keep stock and batch listeners, and skip redundant reads',()=>{
    const {queries,reads,run,context}=dashboard();
    run('setupDataSync();setupDataSync()');
    assert.deepEqual(queries.map(q=>q.path.split('sungamfarm/')[1]),['stocks/current','weaning','grower']);
    assert.equal(context.summary,true);
    assert.equal(run('ventilationHistoryRef'),null);
    assert.equal(run("ensureBatches({metadata:{fromCache:true},docs:[]},'grower',8)"),false);
    assert.equal(run("ensureBatches({metadata:{},docs:state.gBatches.map(b=>({id:'batch_'+b.id}))},'grower',8)"),true);
    assert.deepEqual(reads,[]);
});

test('a boundary date is not split and a full subscription replaces the preview only after server confirmation',async()=>{
    const {queries,run}=dashboard();
    run("previewRecords('SHIPMENTS');previewRecords('SHIPMENTS')");
    assert.equal(queries.length,1);
    const rows=Array.from({length:21},(_,i)=>[String(i),{date:'2026-05-'+(31-Math.min(9,Math.floor(i/2))),count:2}]);
    queries[0].send(rows.slice(0,20));
    assert.equal(queries[0].stopped,true);
    queries[1].send(rows);
    assert.equal(run('state.shipments.length'),21);
    const full=run("modalRecords('shipment_log_export')");
    queries[2].send([],true);
    assert.equal(run('state.shipments.length'),21);
    queries[2].send([...rows,['old',{date:'2019-01-01',count:1}]]);
    await full;
    assert.equal(queries[1].stopped,true);
    assert.equal(run('state.shipments.length'),22);
});

test('weaning history, accident dates and occupied stocking dates are queried on demand',async()=>{
    const {queries,reads,run}=dashboard();
    run("previewRecords('WEANING_RECORDS');previewRecords('ACCIDENTS')");
    assert.deepEqual(queries[0].filter,['id','>=','2026-02-28']);
    assert.deepEqual(queries[1].filter,['date','>=','2026-05-02']);
    const all=run('showAllWeaning()');
    queries[2].send([['2020-05-01',{totalWeaned:14}]]);
    assert.equal(await all,true);
    assert.equal(run("state.weaningRecords['2020-05-01'].totalWeaned"),14);
    await run(`
        Object.assign(state.wBatches[0],{status:'active',pigs:5,penDetails:[2,3,0],penDates:['2026-01-01','2026-01-01','2025-01-01']});
        modalRecords('age_distribution')
    `);
    assert.deepEqual(reads,['farms/sungamfarm/stocking_records/2026-01-01']);
});

test('dashboard and full sow documents produce the same totals and week groups, editing waits for all litters',async()=>{
    const {queries,run,context}=dashboard();
    context.sows=[
        {dbId:'n',parity:7,currentStatus:'포유',history:[1,3,4,7,2,5,6].map(parity=>({parity,date:'2026-01-0'+parity,total:10}))},
        {dbId:'m',parity:0,currentStatus:'임신',matingDate:'2026-01-05'},
        {dbId:'r',parity:2,currentStatus:'재발'},{dbId:'g',parity:0,currentStatus:'이유'}
    ];
    run('applySows(sows.map(s=>({...SowOverview.project(s),dbId:s.dbId})),true)');
    const counts=()=>run(`JSON.stringify(state.sowCache,(k,v)=>Array.isArray(v)?v.map(s=>s.dbId):v)`);
    const compact=counts();
    assert.equal(run('state.sowOverview.find(s=>s.dbId==="n").history.length'),3);
    assert.equal(run('state.sowList.length'),0);
    const pending=run("modalRecords('nursing_week')");
    queries[0].send(context.sows.map(s=>[s.dbId,s]));
    await pending;
    assert.equal(counts(),compact);
    assert.equal(run('state.sowList.find(s=>s.dbId==="n").history.length'),7);
    assert.equal(context.sows[0].history[0].parity,1);
});

test('batch and pen share one listener, and monthly totals replace it with all dates',async()=>{
    const {queries,run,context}=dashboard();
    context.batch={batchId:4,stage:'grower'};
    context.pen={...context.batch,penIndex:1};
    const pending=run("modalRecords('batch_settings',batch)");
    queries[0].send([['a',{stage:'grower',batchId:4,date:'2025-01-02',count:3}]]);
    await pending;
    await run("modalRecords('pen_detail',pen)");
    assert.equal(queries.length,1);
    assert.equal(context.pen.accidents[0].count,3);
    const full=run("modalRecords('accident_monthly_summary')");
    queries[1].send([['b',{count:5}],['a',{count:3}]]);
    await full;
    assert.ok(queries[0].stopped);
    assert.equal(run('state.accidents.length'),2);
});

test('all three sow writers update the overview with the original record',()=>{
    for(const page of ['index','report','pigmom']){
        const html=read(page+'.html');
        assert.match(html,/src="sow-overview\.js/);
        assert.match(html,/SowOverview\.add\(/);
        assert.doesNotMatch(html,/db\.collection\((?:COLS\.SOWS|SOWS_COLLECTION_PATH)\)(?:\.doc\([^)]+\))?\.(add|delete|update)\(/);
    }
});
