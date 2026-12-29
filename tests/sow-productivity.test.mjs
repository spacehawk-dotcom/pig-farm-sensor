import {test} from 'node:test';
import assert from 'node:assert/strict';
import productivity from '../sow-productivity.js';

const record = (parity, total) => ({parity, date:`202${parity}-03-01`, total});
const sow = (sowNo, history) => ({id:sowNo, sowNo, parity:4, currentStatus:'임신', history});
const analyze = (sows, mode='latest', includeZero=false) =>
    productivity.analyze(sows, mode, '2026-12-28', includeZero);

test('산차별 카드에서 3회 30두 이하는 빨강, 그 외 2회 20두 미만은 주황으로 표시한다', () => {
    const assess = (...totals) => productivity.cullAssessment(
        sow('101',totals.map((total,i)=>record(i+1,total))), '2026-12-28');
    assert.equal(assess(),null);
    assert.equal(assess(7),null);
    assert.equal(assess(0,9),null);
    assert.equal(assess(9,11),null);
    assert.deepEqual(assess(9,10),{count:2,total:19});
    assert.deepEqual(assess(10,10,10),{count:3,total:30});
    assert.deepEqual(assess(12,8,10),{count:3,total:30});
    assert.deepEqual(assess(13,8,10),{count:2,total:18});
    assert.equal(assess(11,10,10),null);
    assert.deepEqual(assess(17,10,9,10),{count:3,total:29});
    assert.deepEqual(assess(0,9,10),{count:2,total:19});
    assert.equal(assess(5,7,'',8),null);
});

test('산차별 카드에서 미분만, 중복, 누락 산차와 미확인 기록은 실적으로 합산하지 않는다', () => {
    const assess = history => productivity.cullAssessment(sow('102',history),'2026-12-28');
    assert.equal(assess([record(1,6),{parity:2,date:'',total:7}]),null);
    assert.equal(assess([record(1,6),record(2,8),record(2,9)]),null);
    assert.equal(assess([record(1,6),record(3,8)]),null);
    assert.equal(assess([record(1,6),{...record(2,7),totalBorn:8}]),null);
    assert.deepEqual(assess([record(1,8),record(2,9),{parity:3,date:'',total:0}]),{count:2,total:17});
});

test('최근 두 분만의 총산자수만 더하고 20두는 제외한다', () => {
    const sows = [
        sow('11', [record(1, 16), {parity:4, date:''}, {parity:'3', date:'11/10', totalBorn:'11'}, record(2,8)]),
        sow('12', [record(2,9), record(3,11), record(1,5)]),
        sow('13', [record(3,10), record(2,8), record(4,15)]),
        sow('14', [record(3,9), record(2,8), {parity:4, date:'2027-01-10',total:17}])
    ];
    const original = structuredClone(sows);
    for (const mode of ['latest','three','all']) {
        const {recommendations} = analyze(sows, mode);
        assert.deepEqual(recommendations.map(r => [r.sow.sowNo,r.pairTotal]), [['14',17],['11',19]]);
    }
    assert.deepEqual(sows, original);
    assert.equal(analyze(sows,'three').unknown[0].sow.sowNo, '14');
    assert.equal(analyze(sows).rows.find(r=>r.sow.sowNo==='11').value,11);
});

test('산차가 부족하거나 중복·누락·불일치가 있으면 추천하지 않는다', () => {
    const histories = [
        [record(3,8)],
        [record(1,8),record(3,8)],
        [record(3,8),record(3,7)],
        [record(3,9),record(2,7),record(2,8)],
        [record(3,8),record(2,''),record(1,7)],
        [record(2,7),{...record(3,9),totalBorn:11}],
        [record(2,8),{parity:3,date:'2025-02-11',born:7,weaned:6}],
        [record(2,8),{parity:3,date:'2022-03-01',total:9}]
    ];
    assert.deepEqual(analyze(histories.map((h,i)=>sow(String(i+1),h))).recommendations,[]);
});

test('확인한 0두만 포함하며 비활성·도태 모돈은 제외한다', () => {
    const zero = sow('21',[record(1,0), record(2,10)]);
    const removed = sow('22',[record(1,8),record(2,8)]);
    const sows = [zero,{...removed,isActive:false},{...removed,currentStatus:'도태'}];
    assert.deepEqual(analyze(sows).recommendations,[]);
    assert.deepEqual(analyze(sows,'latest',true).recommendations.map(r=>r.sow.sowNo), ['21']);
});

test('종부 주차는 월~일로 연도를 넘어 비교하고 평균에서 본인만 제외한다', () => {
    const target = sow('31',[
        {parity:1,date:'2025-09-01',total:14},
        {parity:2,date:'2026-04-22',matingDate:'12/29',total:9},
        {parity:3,date:'2026-09-04',matingDate:'2026-05-12',totalBorn:10},
        {parity:4,date:'',matingDate:'2026-10-01'}
    ]);
    const peer = (no, matingDate, total, date='2026-04-26') =>
        sow(no,[{parity:1,date,matingDate,total}]);
    const duplicate = peer('32','2026-01-04',8);
    duplicate.history.push({...duplicate.history[0]});
    const sows = [target, duplicate, {...peer('33','2025-12-30',15),currentStatus:'도태'},
        peer('34','2025-12-28',5), peer('35','2026-01-05',4), peer('36','2026-01-01',''),
        peer('37','2026-01-02',0), peer('38','2026-01-01',8,'2027-01-04'),
        peer('39','2026-05-17',9,'2026-09-09')];
    const original = structuredClone(sows);
    const [row] = analyze(sows,'all').recommendations;
    assert.equal(row.lifetimeCount,3);
    assert.equal(row.lifetimeMean,11);
    const [first,second] = row.comparisons;
    assert.equal(first.matingDate,'2025-12-29');
    assert.equal(first.inferred,true);
    assert.equal(first.monday,'2025-12-29');
    assert.equal(first.peers,2);
    assert.equal(first.peerMean,11.5);
    assert.equal(first.difference,-2.5);
    assert.equal(first.low,2);
    assert.equal(first.total,3);
    assert.equal(first.lowPercent,200/3);
    assert.equal(second.matingDate,'2026-05-12');
    assert.equal(second.monday,'2026-05-11');
    assert.equal(second.difference,1);
    assert.equal(second.lowPercent,50);
    assert.equal(analyze(sows,'three',true).recommendations[0].comparisons[0].total,4);
    assert.deepEqual(sows,original);
});

test('종부일 미기록 및 비교 대상이 없는 주차를 0두로 계산하지 않는다', () => {
    const target = {...sow('40',[
        {parity:1,date:'2025-05-11',total:''},
        {parity:2,date:'2025-10-11',total:7},
        {parity:3,date:'2026-05-02',total:11,matingDate:'2026-01-07'}
    ]),matingDate:'2026-06-10'};
    const [row] = analyze([target]).recommendations;
    assert.equal(row.lifetimeCount,2);
    assert.equal(row.lifetimeMean,9);
    const [missing,only] = row.comparisons;
    assert.equal(missing.matingDate,'미기록');
    assert.equal(missing.lowPercent,undefined);
    assert.equal(only.peers,0);
    assert.equal(only.peerMean,null);
    assert.equal(only.difference,null);
    assert.equal(only.lowPercent,0);
});
