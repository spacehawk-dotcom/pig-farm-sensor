import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import '../report-overview.js';
import '../sow-overview.js';

const {analyze} = createRequire(import.meta.url)('../sow-productivity.js');
const {ReportOverview, SowOverview} = globalThis;
const snap = data => ({metadata:{fromCache:false},data:()=>data});

function source(id) {
    const ref = {
        onSnapshot(options,send,fail) {
            Object.assign(this,{send,fail});
            return () => { this.stopped = true; };
        }
    };
    const collection = {
        id, parent:{collection:()=>({doc:key => {
            assert.equal(key,'reportV1_'+id);
            return ref;
        }})},
        where(...args) { this.range = args; return this; },
        onSnapshot:ref.onSnapshot
    };
    const received = [];
    const stop = ReportOverview.annual(collection,'2026-01-20').onSnapshot({},
        s=>received.push(s.docs.map(d=>d.id).join(',')),assert.fail);
    return {ref,collection,received,stop};
}

test('annual report uses exact dates, receipt priority and stable ordering within a shared month',async()=>{
    const {ref,received,stop} = source('feed_orders');
    const rows = {
        c:{date:'2026-01-25'}, a:{date:'2026-01-10',receivingDate:'2026-01-20'},
        b:{date:'2026-01-23',deliveryDate:'2026-01-19'}
    };
    await ref.send({metadata:{fromCache:true}});
    assert.deepEqual(received,[]);
    await ref.send(snap({since:'2026-01-01',rows}));
    delete rows.c;
    rows.b.deliveryDate='2026-01-21';
    await ref.send(snap({since:'2026-01-01',rows}));
    assert.deepEqual(received,['a,c','a,b']);
    stop();
    assert.ok(ref.stopped);
});

test('rebuild will not overwrite a concurrent edit and falls back to the original query on failure',async()=>{
    const {ref,collection,received,stop} = source('shipments');
    collection.get = async()=>({metadata:{},docs:[{id:'old',...snap({date:'2026-01-24',count:2})}]});
    let writes=0;
    ref.firestore = {runTransaction:fn=>fn({get:async()=>snap({revision:9}),set:()=>writes++})};
    await ref.send(snap({revision:8}));
    assert.equal(writes,0);
    assert.deepEqual(received,[]);
    assert.equal(collection.range[2],'2026-01-01');
    ref.fail();
    assert.equal(collection.range[2],'2026-01-20');
    collection.send({docs:[{id:'updated'}]});
    assert.deepEqual(received,['updated']);
    stop();
    assert.ok(collection.stopped);
});

test('all parity, comparison and culling results survive report projection',()=>{
    const sow={sowNo:'17',id:'doc17',parity:4,currentStatus:'포유',isActive:true,history:[
        {parity:2,total:10,date:'2025-01-01'},
        {parity:4,totalBorn:9,date:'2026-01-01',matingDate:'2025-09-08'},
        {parity:3,total:8,date:'2025-07-01'},
        {parity:1,total:14,date:'2024-07-01'}
    ]};
    const sows=[sow,{...sow,sowNo:'18',isActive:false},
        {...sow,sowNo:'19',history:[{...sow.history[1],total:12},sow.history[2]]}];
    const compact=sows.map(s=>SowOverview.forReport({...SowOverview.project(s),dbId:s.id}));
    for(const mode of ['all','three','latest']) {
        const expected=analyze(sows,mode,'2027-01-01',false);
        assert.equal(expected.recommendations[0].lifetimeCount,4);
        assert.deepEqual(analyze(compact,mode,'2027-01-01',false),expected);
    }
});

test('calendar totals include same-day pens, exclude estimates and stop at today',()=>{
    const records=[
        {date:'2027-01-01',count:'11'}, {date:'2027-01-01',count:9},
        {date:'2027-01-02',count:3}, {date:'2027-01-03',count:20},
        {date:'2027-01-02',count:12,isExpected:true}, {date:'2026-12-31',count:4},
        {date:'2026-01-01',count:5}, {date:'2025-05-30',count:1},
        {date:'2027-01-01',count:'invalid'}, {count:12}
    ];
    const totals = (shipments,today) => ReportOverview.calendarStats({shipments,today}).map(r=>[r.year,r.shipped]);
    assert.deepEqual(totals(records,'2027-01-02'),
        [['2027',23],['2026',9],['2025',1]]);
    assert.deepEqual(totals(records,'2028-01-01')[0],['2028',0]);
    assert.deepEqual(totals([],'2027-07-01'),[['2027',0]]);
});

test('the rolling sow average includes this month, drops the oldest month and crosses December',()=>{
    const counts = {'2026-01':999, '2027-02':100};
    for(let n=0;n<12;n++){
        const key = new Date(Date.UTC(2026,1+n,1)).toISOString().slice(0,7);
        counts[key] = 200+n;
    }
    assert.deepEqual(SowOverview.monthlyAverage(counts,'2027-01'),
        {from:'2026-02',to:'2027-01',months:12,average:206});
    assert.deepEqual(SowOverview.monthlyAverage(counts,'2027-02'),
        {from:'2026-03',to:'2027-02',months:12,average:197});
    assert.equal(SowOverview.monthlyAverage(counts,'2027-01',2027).average,211);
    assert.equal(SowOverview.monthlyAverage(counts,'2027-01',2028).months,0);
});

test('rolling average excludes unrecorded, zero, future and invalid months instead of dividing by twelve',()=>{
    const counts = {'2026-06':999,'2026-07':'201','2026-08':0,'2026-09':null,'2026-10':'',
        '2026-11':-3,'2026-12':true,'2026-13':100,'2027-01':2.2,'2027-05':'bad','2027-06':204,'2027-07':100};
    assert.deepEqual(SowOverview.monthlyAverage(counts,'2027-06'),
        {from:'2026-07',to:'2027-06',months:2,average:203});
    assert.equal(SowOverview.monthlyAverage(undefined,'2027-06').average,null);
    assert.equal(SowOverview.monthlyAverage(counts,'2027-06',2026).average,600);
    for(const page of ['report','pigmom']){
        const html=readFileSync(new URL('../'+page+'.html',import.meta.url),'utf8');
        assert.ok(html.includes('SowOverview.monthlyAverage(farmSettings.monthlySowCounts, currentMonth)'));
        assert.ok(html.includes('stats.sowAverage.average ?? stats.total'));
        assert.doesNotMatch(html,/avgSowCount|연평균 상시 모돈수로 적용/);
    }
});

test('PSY and MSY average only positive monthly counts in the same year and preserve missing history',()=>{
    const [current,previous,older]=ReportOverview.calendarStats({
        today:'2027-01-02',currentSows:200,
        monthlySows:{'2027-03':120,'2026-01':200,'2026-04':null,'2026-05':0,'2026-12':220},
        weaning:{'2027-01-02':{totalWeaned:150},'2027-01-05':{totalWeaned:100},
            '2026-01-01':{totalWeaned:2100},'2026-12-31':{totalWeaned:2100},'2025-12-31':{totalWeaned:1950}},
        shipments:[{date:'2026-01-01',count:2100},{date:'2026-12-31',count:1995},{date:'2025-01-01',count:500}]
    });
    assert.deepEqual([current.avgSows,current.weaned,current.psy,current.msy],[200,150,'0.8','0.0']);
    assert.deepEqual([previous.months,previous.avgSows,previous.psy,previous.msy],[2,210,'20.0','19.5']);
    assert.equal(older.psy,null);
    assert.equal(older.msy,null);
    assert.equal(older.fcr,null);
});

test('calendar FCR uses delivery day, imported month replacement, kg conversion and weight fallback',()=>{
    const doc = (id,row)=>({id,data:()=>row});
    const early=doc('early',{date:'2025-12-28',deliveryDate:'2026-01-01',quantity:10});
    const recent=doc('recent',{date:'2026-12-29',receivingDate:'2027-01-02',quantity:2});
    const old=ReportOverview.previousOrders([{docs:[early,recent]},{docs:[early]}],'2026-01-02');
    assert.deepEqual(old,[early.data()]);
    const orders=ReportOverview.withImportedFeed([...old,recent.data(),{date:'2027-01-01 08:00',quantity:200,unit:'kg'},
        {date:'2027-01-03',quantity:40}],[{date:'2026-01-28',quantity:3.45}]);
    const [now,last]=ReportOverview.calendarStats({
        today:'2027-01-02',orders,weights:{'2027-01-01':{avgWeight:110}},
        shipments:[{date:'2027-01-01',count:10},{date:'2026-12-31',count:10}]
    });
    assert.deepEqual([now.feedKg,now.liveKg,now.fcr,now.estimatedHeads],[2200,1100,'2.00',0]);
    assert.deepEqual([last.feedKg,last.liveKg,last.fcr,last.estimatedHeads],[3450,1150,'3.00',10]);
    assert.equal(ReportOverview.calendarStats({today:'2027-01-02',orders})[0].fcr,null);
});

test('rolling FCR includes both boundaries, combines kg across years and ignores future or planned shipments',()=>{
    const period={
        since:'2026-01-02',today:'2027-01-02',
        orders:[{date:'2026-01-01',quantity:7},{date:'2026-01-02',quantity:3},
            {date:'2026-12-30',deliveryDate:'2027-01-02',quantity:1200,unit:'kg'},
            {date:'2027-01-01',receivingDate:'2027-01-03',quantity:2}],
        weights:{'2026-01-02':{avgWeight:100}},
        shipments:[{date:'2026-01-01',count:30},{date:'2026-01-02',count:10},
            {date:'2027-01-01',count:40,isExpected:true},{date:'2027-01-02',count:4},{date:'2027-01-03',count:25}]
    };
    assert.deepEqual(ReportOverview.periodFcr(period),{shipped:14,feedKg:4200,liveKg:1460,estimatedHeads:4,fcr:'2.88'});
    assert.equal(ReportOverview.calendarStats(period)[0].fcr,'2.61');
    assert.equal(ReportOverview.periodFcr({...period,shipments:[]}).fcr,null);
    assert.equal(ReportOverview.periodFcr({...period,orders:[]}).fcr,null);
});

test('weaning averages weight each week by litters and separate calendar years',()=>{
    const records=[
        {date:'2026-12-31',sowCount:10,totalWeaned:100},
        {date:'2026-01-01',sowCount:'2',totalWeaned:'24'},
        {date:'2026-12-24',sowCount:0,totalWeaned:99},
        {date:'2027-01-01',sowCount:3,totalWeaned:36},
        {date:'2027-01-08',sowCount:3,totalWeaned:19}
    ];
    assert.deepEqual(ReportOverview.weaningByYear(records,'2027-01-02'),[
        {year:'2027',heads:36,litters:3,average:'12.0'},
        {year:'2026',heads:124,litters:12,average:'10.3'}
    ]);
    assert.equal(records[0].date,'2026-12-31');
});

test('the report loads older years on demand and retains settlement and rolling metrics',()=>{
    const html=readFileSync(new URL('../report.html',import.meta.url),'utf8');
    assert.doesNotMatch(html,/출하 기록 및 예정|TempTable|history_logs|selectedShipment|isShipmentScheduleOpen/);
    assert.match(html,/monthlySettlementStats\.filter/);
    assert.match(html,/salesMonths\.map/);
    assert.ok(html.includes("String(st.date || '').replace(/-/g,'/')"));
    assert.match(html,/onClick=\{\(\) => openWeaningModal\(st\)\}/);
    assert.match(html,/Object.entries\(summaryInfo\)\.map/);
    for (const title of ['평균 복당 이유두수','사료 주문 요약','출하 정산','폐사·도태 현황']) {
        assert.ok(html.includes("title:'"+title+"'"));
    }
    assert.match(html,/stats\.msy = avgSows > 0 \? \(yearlyShipped \/ avgSows\)/);
    assert.match(html,/stats\.psy = avgSows > 0 \? \(manualYearlyWeaned \/ avgSows\)/);
    assert.match(html,/ReportOverview\.annual/);
    assert.match(html,/label="최근 1년 전체 FCR" value=\{dashboardStats\.fcr/);
    assert.match(html,/최근 1년 전체 FCR \{rolling\.fcr/);
    assert.match(html,/ReportOverview\.periodFcr\(\{\s*since:oneYearAgoStr, today/);
    assert.match(html,/detail\(rolling\)/);
    for(const name of ['psy','msy','fcr']){
        const card=html.match(new RegExp('<Metric icon="[^"]+"[^<]*?setYearMetric\\(\''+name+'\'\\)[^<]*?/>'));
        assert.ok(card);
        assert.doesNotMatch(card[0],/note=/);
    }
    assert.match(html,/setYearMetric\('shipped'\)/);
    assert.match(html,/FarmReads\.useLive\(user, oneYearAgoStr, yearMetric === 'fcr'/);
    assert.doesNotMatch(html,/showFormulaModal|현재 PSY|현재 MSY|농장 전체 FCR/);
    assert.match(html,/where\('date', '<', oneYearAgoStr\)/);
});
