import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import api from '../batch-history.js';
const history = api.BatchHistory;

const html = readFileSync(new URL('../index.html',import.meta.url),'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const blank = vm.runInNewContext('(' + script.slice(script.indexOf('function getEmptyBatch'),script.indexOf('const firebaseConfig')) + ')');
const empty = (id,stage) => structuredClone(blank(id,stage === 'grower'));

function fixture(stage='grower',id=5) {
    const data = new Map();
    let sequence = 0;
    const snapshot = ref => {
        const value = structuredClone(data.get(ref.path));
        return {id:ref.id,ref,exists:value !== undefined,data:()=>structuredClone(value)};
    };
    const collection = path => ({
        id:path.split('/').at(-1),
        async get(options) {
            assert.equal(options.source,'server');
            return {docs:[...data.keys()].filter(p=>p.startsWith(path+'/')).map(p=>snapshot(this.doc(p.split('/').at(-1))))};
        },
        doc(key = 'event' + ++sequence) {
            return {parent:this,id:key,path:path+'/'+key,collection:c=>collection(path+'/'+key+'/'+c)};
        },
        where(k,op,values) {
            assert.equal(op,'in');
            return {get: async options=>{
                assert.equal(options.source,'server');
                const docs = [...data].filter(([p,v])=>p.startsWith(path+'/') && values.includes(v[k]))
                    .map(([p])=>snapshot(this.doc(p.split('/').at(-1))));
                return {docs};
            }};
        }
    });
    const db = {
        async runTransaction(cb) {
            const writes = [];
            const result = await cb({
                get:async ref=>{ assert.equal(writes.length,0,'read after write');return snapshot(ref); },
                set:(ref,value)=>writes.push([ref.path,structuredClone(value)]),
                delete:ref=>writes.push([ref.path,undefined]),
                update:(ref,patch)=>{assert.ok(data.has(ref.path));writes.push([ref.path,{...data.get(ref.path),...structuredClone(patch)}]);}
            });
            if (db.fail) throw Error('quota');
            for (const [key,value] of writes) value===undefined ? data.delete(key) : data.set(key,value);
            return result;
        }
    };
    const acc=collection('accidents'),ref=collection(stage).doc('batch_'+id);
    const original=empty(id,stage);
    Object.assign(original,{pigs:31,pens:2,status:'active',memo:'<기록>',savedVentSettings:{id:'v1'},custom:false});
    original.penDetails.splice(0,2,10,21);
    original.penDates.splice(0,2,'2026-10-11','2026-10-22');
    original.penIsSick[0]=true;
    if (stage==='grower') original.pendingShipments=[{date:'2027-01-01',items:[{pIdx:0,count:5}]}];
    data.set(ref.path,structuredClone(original));
    const row = {stage,batchId:id,penIndex:0,count:1,date:'2026-11-01'};
    data.set('accidents/a',row);
    data.set('accidents/b',{...row,batchId:String(id),penIndex:1,archived:false});
    data.set('accidents/older',{...row,archived:true});
    data.set('accidents/other',{...row,stage:stage==='grower'?'weaning':'grower'});
    const service=history.create(db,acc,()=>'anonymous-user-123456',()=>++sequence);
    const live=()=>snapshot(ref).data();
    const view=()=>service.remember({...live(),localTransferRecords:[]},snapshot(ref));
    const reset=(pen=null,screen=view())=>service.reset(ref,screen,stage,id,empty(id,stage),pen);
    const entry=key=>({id:key,...data.get(history.collection(ref).doc(key).path)});
    return {service,db,data,ref,original,view,live,reset,entry};
}

test('전체 리셋만 이동 기록 전 페이지를 삭제하고 원래 ID로 복원한다',async()=>{
    const {service,data,ref,reset,entry,db}=fixture();
    const path=ref.path+'/transfer_records/';
    for(let i=0;i<25;i++) data.set(path+i,{kind:i?'manual':'transfer',count:i+1});
    const other='weaning/batch_1/transfer_records/0';
    data.set(other,data.get(path+'0'));
    const before=structuredClone(data);
    await reset(0);
    assert.equal(data.get(path+'0').count,1);
    db.fail=true;
    await assert.rejects(reset(),/quota/);
    assert.equal(data.get(path+'24').count,25);
    db.fail=false;
    const id=await reset();
    assert.equal(entry(id).transfers.length,25);
    assert.ok(![...data.keys()].some(k=>k.startsWith(path)));
    assert.deepEqual(data.get(other),before.get(other));
    data.set(path+'0',{count:42});
    await assert.rejects(service.restore(ref,id),/이동 기록/);
    data.delete(path+'0');
    await service.restore(ref,id);
    for(let i=0;i<25;i++) assert.deepEqual(data.get(path+i),before.get(path+i));
});
test('수기 이동이 추가된 경우 이전 화면에서 초기화하거나 복원할 수 없다',async()=>{
    const {service,ref,view,reset,live,entry}=fixture();
    const old=view(), active=view();
    await service.manualTransfer(ref,active,{count:1});
    await assert.rejects(reset(null,old),/다른 변경/);
    const id=await reset(null,active);
    await service.manualTransfer(ref,view(),{count:2});
    assert.equal(service.restorable(live(),entry(id)),false);
});
for(const [stage,n] of [['weaning',1],['grower',5],['grower',7],['grower',8]]) {
    test(stage+' '+n+' 백업과 초기화 취소, 폐사 이력 원상 복구',async()=>{
        const {service,data,ref,original,live,reset,entry}=fixture(stage,n);
        const old=structuredClone(data);
        const id=await reset();
        assert.deepEqual(entry(id).before,original);
        assert.equal(entry(id).actor,'123456');
        assert.equal(entry(id).related.length,2);
        assert.equal(live().pigs,0);
        assert.equal(data.get('accidents/a').archived,true);
        assert.equal(data.get('accidents/b').archivedByReset,id);
        assert.deepEqual(data.get('accidents/older'),old.get('accidents/older'));
        assert.deepEqual(data.get('accidents/other'),old.get('accidents/other'));
        assert.ok(service.restorable(live(),entry(id)));
        assert.match(history.renderEntry(entry(id),true,true),/초기화 취소/);
        assert.match(history.renderEntry(entry(id),true,false),/백업 복원/);
        assert.doesNotMatch(history.renderEntry(entry(id),true,false),/<기록>/);
        await assert.rejects(reset(),/이미 초기화/);
        await service.restore(ref,id);
        const {batchChangeId,...restored}=live();
        assert.deepEqual(restored,original);
        for(const [path,v] of old) if(path!==ref.path) assert.deepEqual(data.get(path),v);
        assert.equal(entry(batchChangeId).source,id);
        assert.equal(entry(id).restoredBy,batchChangeId);
        await assert.rejects(service.restore(ref,id),/변경/);
        assert.doesNotMatch(history.renderEntry(entry(id),false,false),/data-restore/);
    });
}

test('후보사 개별 칸은 해당 칸만 비우고 복원',async()=>{
    const f=fixture('grower',8);
    const id=await f.reset(0);
    assert.equal(f.live().pigs,21);
    assert.equal(f.live().penDetails.length,7);
    assert.equal(f.live().penDates[1],'2026-10-22');
    assert.equal(f.data.get('accidents/b').archived,false);
    assert.equal(f.entry(id).related.length,1);
    await f.service.restore(f.ref,id);
    assert.deepEqual(f.live().penDetails,f.original.penDetails);
});

test('백업 또는 복원 트랜잭션 실패 시 변경 없음',async()=>{
    const f=fixture();
    const old=structuredClone(f.data);
    f.db.fail=true;
    await assert.rejects(f.reset(),/quota/);
    assert.deepEqual(f.data,old);
    f.db.fail=false;
    const id=await f.reset(), state=structuredClone(f.data);
    f.db.fail=true;
    await assert.rejects(f.service.restore(f.ref,id),/quota/);
    assert.deepEqual(f.data,state);
});

test('과거 창에서 초기화하거나 메모를 덮어쓸 수 없음',async()=>{
    const f=fixture(), old=f.view();
    await f.service.edit(f.ref,old,{memo:'새 기록'},'메모 수정');
    const row=f.entry(f.live().batchChangeId);
    assert.equal(row.oldValues.memo,f.original.memo);
    assert.equal(row.newValues.memo,'새 기록');
    await assert.rejects(f.reset(null,old),/변경/);
    await assert.rejects(f.service.edit(f.ref,old,{memo:'x'},'메모 수정'),/변경/);
    assert.equal(f.live().memo,'새 기록');
});

test('다른 작업, 새 입식, 다시 0두가 된 뒤에도 이전 백업으로 덮어쓰지 않음',async()=>{
    const f=fixture(), id=await f.reset();
    await f.service.edit(f.ref,f.view(),{pigs:10,penDetails:f.original.penDetails},'입식');
    await assert.rejects(f.service.restore(f.ref,id),/변경/);
    const next=await f.reset();
    assert.notEqual(id,next);
    await assert.rejects(f.service.restore(f.ref,id),/변경/);
    assert.equal(f.live().batchChangeId,next);
});

test('외부 변경과 숨긴 폐사 기록의 충돌 확인',async()=>{
    const f=fixture(), id=await f.reset(), unchanged=f.live();
    f.data.set(f.ref.path,{...unchanged,memo:'별도 변경'});
    await assert.rejects(f.service.restore(f.ref,id),/변경/);
    f.data.set(f.ref.path,unchanged);
    f.data.get('accidents/b').count=4;
    await assert.rejects(f.service.restore(f.ref,id),/폐사/);
    assert.equal(f.live().pigs,0);
    assert.equal(f.data.get('accidents/a').archived,true);
});

test('사육현황 스크립트와 초기화 경로',()=>{
    new vm.Script(script);
    assert.match(html,/src="batch-history.js/);
    assert.match(script,/batchHistory.reset\(/);
    assert.match(script,/batchHistory.write\(tx, destSnap/);
    assert.doesNotMatch(script,/\.set\(emptyBatch\)|\.set\(state\.[wg]Batches/);
});
