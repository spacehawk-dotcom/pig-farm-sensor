import {test} from 'node:test';
import assert from 'node:assert/strict';
import trace from '../trace-month.js';
import {closeMonth} from '../netlify/functions/trace-monthly.mjs';
import app from '../trace-app.js';

const data = () => ({
    stocks:{manualReplacement:3,boar:2,avgPiglets:12.5},
    weaning:[{id:1,penDetails:[11,12],penDates:['2026-11-21','2026-11-20'],pigs:23}],
    grower:[{id:1,penDetails:[13,14,2],penDates:['2026-09-22','2026-09-21',''],pigs:29},
            {key:'batch_8',pigs:7}],
    sows:[
        {parity:1,currentStatus:'포유',matingDate:'2026-08-20',history:[{date:'12/13',matingDate:'08/20',total:16,born:13}]},
        {parity:0,currentStatus:'임신',matingDate:'2026-12-10',history:[{matingDate:'2026-12-10',date:''}]},
        {parity:0,currentStatus:'대기'},
        {parity:3,currentStatus:'이유',history:[{matingDate:'2026-12-20'},{date:'2026-12-01',totalBorn:12,born:11},{date:'2025-12-01',totalBorn:30}]}],
    weaning_records:[{key:'2026-12-10',sowCount:4,totalWeaned:41},{key:'2026-11-30',sowCount:9,totalWeaned:90}],
    shipments:[{date:'2026-12-31',count:70},{date:'2027-01-01',count:11},{date:'2026-12-12',count:4,isExpected:true}],
    feed_orders:[
        {date:'2026-11-30',deliveryDate:'2026-12-01',quantity:0.2,bulkBin:'지대 스페셜플러스'},
        {date:'2026-12-07 17:00',quantity:.01,bulkBin:'지대 스페셜플러스',bagWeightKg:10},
        {date:'2026-12-04',quantity:3.45},{date:'2026-12-10',quantity:1,isShared:false},
        {date:'2026-12-30',deliveryDate:'2027-01-01',quantity:3}]
});

test('연말 재고와 월간 실적, 60·61·120·121일령, 미확인 두수 및 중복 종부일',()=>{
    const d=data(), orig=structuredClone(d);
    const r=trace.summarize(d,'2026-12-31');
    assert.deepEqual(r.stock,{sows:3,gilts:10,boars:2,piglets:23,growers:25,finishers:14,unknown:2,nursingPigs:12,replacement:3,giltBarn:7,total:79});
    assert.deepEqual(r.stats,{matings:2,farrowings:2,weaningLitters:4,born:28,nursing:24,weaned:41,shipped:70,feedKg:3560});
    assert.deepEqual(d,orig);
    assert.equal(trace.summarize(d,'2026-12-15').stats.shipped,0);
    assert.equal(trace.summarize(d,'2026-12-31',false).stock,null);
});

test('연도가 없는 분만일은 종부일이나 예정일에 관계없이 2026년으로만 집계',()=>{
    const d=data();
    d.sows=[{matingDate:'2026-09-15',history:[{date:'01/08',matingDate:'09/15',total:15,born:12},{date:'1/2',matingDate:'2025-09-10',total:13,born:10},{date:'2027-01-06',total:9,born:8},{date:''}]}];
    const result=trace.summarize(d,'2026-01-31');
    assert.equal(result.stats.born,28);
    assert.equal(result.stats.farrowings,2);
    assert.ok(!result.notes.some(n=>n.includes('추정')));
    assert.equal(trace.summarize(d,'2027-01-31').stats.born,9);
});

test('한국 시간 자정 직전 데이터만 저장하고 재시도 시 덮어쓰지 않음',async()=>{
    for(const day of ['2026-12-31','2028-02-29','2027-02-28','2027-04-30']){
        let saved, reads=0;
        const load=async time=>{assert.equal(time,day+'T14:59:59.999999Z');reads++;return data()};
        const request=async(url,opt)=>{
            if(!opt.method) return {ok:!!saved,status:saved?200:404};
            assert.equal(opt.method,'POST');
            assert.ok(url.endsWith('?documentId='+day.slice(0,7)));
            saved=JSON.parse(JSON.parse(opt.body).fields.report.stringValue);
            return {ok:true,status:200};
        };
        assert.equal(await closeMonth(new Date(day+'T14:59:59Z'),load,request),'skip');
        assert.equal(await closeMonth(new Date(day+'T15:02:00Z'),load,request),'created');
        assert.equal(saved.asOf,day);
        assert.equal(await closeMonth(new Date(day+'T15:17:00Z'),load,request),'exists');
        assert.equal(reads,1);
    }
});

test('조회 실패 시 빈 자료로 마감하지 않음',async()=>{
    let writes=0;
    await assert.rejects(closeMonth(new Date('2026-12-31T15:02:00Z'),async()=>{throw Error('offline')},async(_,opt)=>{
        if(opt.method) writes++;
        return {status:404};
    }),/offline/);
    assert.equal(writes,0);
});

test('독립 앱에서 전월 저장본과 이번 달 누계를 같은 표로 조회',async()=>{
    const d=data(), saved=trace.summarize(d,'2026-12-31');
    const source={archived:async()=>saved,load:async()=>d};
    const pair=await app.compare('2027-01','2027-01-02',source);
    const html=app.render(pair);
    assert.ok(pair[0].saved && pair[1].live);
    assert.equal(pair[1].stats.shipped,11);
    assert.match(html,/12월.*1월.*증감/);
    assert.match(html,/3\.56</);
    assert.match(html,/-59</);
    for (const label of ['실 모돈','후보돈','웅돈','자돈','육성돈','비육돈','교배복수','분만복수','이유복수','총산자수','포유','총이유두수','출하두수','총사료']) assert.ok(html.includes(label));
});
test('일일 재고로 복원하되 일령별 두수와 증감을 임의로 계산하지 않음',async()=>{
    const d=data(), history={stocks:{sow:234,replacement:20,gilt_batch:12,boar:6,piglet:1256,grower:1566}};
    const pair=await app.compare('2026-12','2026-12-31',{archived:async()=>null,history:async()=>history,load:async()=>d});
    assert.equal(pair[0].stock.total,3094);
    assert.equal(pair[0].stock.gilts,32);
    assert.equal(pair[0].stock.growers,undefined);
    assert.match(app.render(pair),/자돈<span class="age">\(~2개월\)<\/span><\/th><td>—<\/td><td>23<\/td><td class="">—/);
    assert.equal(trace.recover(d,'2026-11',null).stock,null);
    assert.equal(trace.recover(d,'2026-11',{stocks:{sow:222}}).stock,null);
    assert.match(app.render(pair),/복원 기록 저장/);
});
test('두 달 모두 저장된 경우 현재 자료를 조회하지 않음',async()=>{
    const pair=await app.compare('2026-12','2027-01-17',{archived:async m=>trace.summarize(data(),trace.lastDay(m))});
    assert.ok(pair.every(r=>r.saved));
    assert.doesNotMatch(app.render(pair),/복원 기록 저장/);
});
test('같은 모돈의 연도 없는 분만일과 같은 날짜의 중복 기록은 한 번만 집계',()=>{
    const d=data();
    d.sows=[{parity:4,matingDate:'2027-01-15',history:[{parity:3,date:'12/20',total:15,born:12},{parity:2,date:'12/20',total:12,born:10}]}];
    assert.equal(trace.summarize(d,'2026-12-31').stats.born,15);
});

test('같은 모돈의 같은 산차·종부일·산자·포유 기록은 월 1복, 다른 모돈은 별도 집계',()=>{
    const d=data();
    const row={parity:4,matingDate:'2026-08-18',total:13,born:13};
    const history=['2026-12-14','2026-12-15','2026-12-15'].map(date=>({...row,date}));
    d.sows=[{history},{history:[history[0]]}];
    const result=trace.summarize(d,'2026-12-17',false);
    assert.equal(result.stats.farrowings,2);
    assert.equal(result.stats.born,26);
    assert.equal(result.stats.nursing,26);
    assert.match(result.notes.join(' '),/중복 분만 기록 2건/);
    assert.equal(history.length,3);
});
