import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import V from '../ventilation.js';
import VentCore from '../simulation-core.js';

const now = Date.parse('2026-12-24T09:00:00+09:00');
const date = n => new Date(now - 86400000*n).toISOString().slice(0,10);
const batch = (age, days, count=300) => ({
    status:'active', id:1, penDates:[date(age-20)], penDetails:[count], growerInDate:date(days),
    ventilationOverrides:{coefficient:0.5,f500_1:{t:16,min:90,diff:3},f500_2:{t:19,min:82}}
});
function review(data, temp, time=now) {
    const r=V.kunokReview(data,'batch_1',{temp,time},now);
    if (r.hold) return r;
    return V.calculateOptimalSettings(r.age,V.calculateWeight(r.age),r.count,null,'육성사',r.stockDiffDays,[],r.overrides,true);
}

test('입식과 평균일령 경계 및 CH2 +1도, 저장한 편차만 유지', () => {
    for (const [age,days,t] of [[130,0,26],[120,7,26],[79,8,26],[80,8,25],[99,30,25],[100,35,24],[119,42,24],[120,42,23]]) {
        const opt=review(batch(age,days),11);
        assert.deepEqual([opt.f500_1.t,opt.f500_2.t,opt.f500_1.diff,opt.f500_2.diff],[t,t+1,3,4]);
        assert.equal(opt.coefficient,days<=7?0.3:0.5);
        assert.equal(opt.f500_1.min,opt.recommendedMinimum.f500_1.rate);
    }
});

test('실외 5도 이하와 측정 유효시간, 미수신 시 보류, 입식 초기 예외', () => {
    const d=batch(100,8);
    assert.equal(review(d,5,now-900000).coefficient,0.3);
    assert.equal(review(d,0,now+30000).coefficient,0.3);
    assert.equal(review(d,5.01).coefficient,0.5);
    for (const [t,time] of [[null,now],[NaN,now],[5,now-900001],[7,now+30001]]) {
        assert.ok(review(d,t,time).hold);
        assert.equal(review(batch(120,7),t,time).coefficient,0.3);
    }
    assert.equal(d.ventilationOverrides.coefficient,0.5);
});

test('근옥의 OFF 조건이면 고온에서도 2그룹 출력은 0이고 잘못된 배치는 계산하지 않음', () => {
    const d=batch(192,114,53);
    const result=review(d,10);
    assert.equal(result.f500_2.max,0);
    assert.equal(VentCore.rate(40,{...result.f500_2,p:4}),0);
    for (const fields of [{status:'empty'},{penDetails:[0]},{penDetails:[1,1]},{growerInDate:date(-1)},
        {ventilationOverrides:{f500_2:{diff:16}}}]) assert.ok(review({...d,...fields},10).hold);
});

test('7개 배치별 근옥 계수와 해제, 만료, 누락, 기온 및 입식 우선순위', () => {
    const values={syncedAt:now};
    const check=(id,temp=6,days=8)=>V.syncedKunokReview({...batch(105,days),id},'batch_'+id,{temp,time:now},values,now);
    for (let id=1;id<=7;id++) values['batch_'+id]=id/10;
    for (let id=1;id<=7;id++) assert.equal(check(id).overrides.coefficient,id/10);
    values.batch_2=null;
    assert.equal(check(2).overrides.coefficient,0.5);
    for (const bad of [undefined,0,-1,'0.6',false,11,NaN]) {
        values.batch_2=bad;
        assert.ok(check(2).hold);
    }
    values.syncedAt=now-1200001;
    assert.ok(check(1).hold);
    for (const r of [check(1,5),check(1,12,7)]) {
        assert.ok(!r.hold);
        assert.equal(r.overrides.coefficient,0.3);
    }
});

test('온도와 환기 그래프는 근옥 기준온도, 2그룹 정지, 최소 요구 풍량을 표시', () => {
    const charts={};
    const code=readFileSync(new URL('../ventilation-history-charts.js',import.meta.url),'utf8')
        .replace('export function','function');
    const history=vm.runInNewContext(code+';createHistoryCharts()',{
        window:{VentCore},
        document:{getElementById:id=>({id,getContext:()=>id})},
        Chart:class {constructor(ctx,config){charts[ctx.id||ctx]=config.data.datasets;}}
    });
    const opt=review(batch(192,114,53),4);
    history.render([{time:now,data:{'육성_1배치':{temp:38},외부온도:{temp:4}}}],
        '육성_1배치',opt,V.calculateWeight(192),53,{start:now-60000,end:now+60000});
    assert.equal(charts.tempChart[1].data[0].y,23);
    assert.equal(charts.ventChart[1].data[0].y,0);
    assert.equal(charts.flowChart.find(d=>d.label==='최소 요구량').data[0].y,opt.minRequiredCMH);
});

test('온도점검 요약, 배치 선택, 외기 만료 및 회복을 저장 기능 없이 처리', () => {
    const html=readFileSync(new URL('../temp.html',import.meta.url),'utf8');
    assert.doesNotMatch(html,/그룹별 최적 권장 설정|group-settings-editor|save-group-settings|runTransaction|updateDoc/);
    const summary = html.split('<table class="review-table">')[1].split('</table>')[0];
    const headings = [...summary.matchAll(/<th scope="col" class="[^"]+">([^<]+)/g)].map(m=>m[1].trim());
    assert.deepEqual(headings, ['배치','내부 정보','실내온도','1그룹','2그룹','3그룹','4그룹']);
    const code=html.split('<script type="module">')[1].split('</script>')[0]
        .replace(/^\s*import .*$/gm,'').replace('initFirebase();','');
    function element() {
        const listeners={};
        return {classList:{add(){},remove(){},toggle(){}},appendChild(){},style:{},value:'',
            addEventListener(type,fn){listeners[type]=fn;},
            dispatchEvent(e){listeners[e.type]({target:this});},click(){this.dispatchEvent({type:'click'});}};
    }
    const elements=Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(m=>[m[1],element()]));
    const fixture={id:'batch_1',data:()=>batch(100,12)};
    const older={id:'batch_3',data:()=>({...batch(192,114,53),id:3})};
    const docs=[fixture,older];
    let publish;
    const ctx=vm.createContext({
        document:{getElementById:id=>elements[id],createElement:element,addEventListener(){}},
        window:{FarmVentilation:V,addEventListener(){}},createHistoryCharts:()=>({}),
        Date:class extends Date { static now(){return now;} }, Event,setInterval(){},
        collection(){},doc:(_,path)=>path,onSnapshot(path,cb){
            if (path==='farms/sungamfarm/kunok_review/coefficients') publish=v=>cb({data:()=>({syncedAt:now,batch_1:v})});
            else cb({docs,forEach:fn=>docs.forEach(fn)});
        }
    });
    vm.runInContext('"use strict";'+code+';startFarmDataSync()',ctx);
    const refresh=temp=>vm.runInContext('outdoorMeasurement={time:Date.now(),temp:'+temp+'};refreshAutomaticSettings()',ctx);
    assert.match(elements.all_batches_tbody.innerHTML,/계산 보류/);
    const checkInside = () => {
        const cells = [...elements.all_batches_tbody.innerHTML.matchAll(/<td class="inside">([\s\S]*?)<\/td>/g)];
        const values = cells.map(cell=>[...cell[1].matchAll(/<span>(.*?)<\/span>/g)].map(m=>m[1].replace(/<i.*?<\/i>/,'')));
        assert.deepEqual(values, [['100일','53.2kg','300두'],['192일','110kg','53두']]);
    };
    checkInside();
    refresh(5);
    checkInside();
    assert.match(elements.all_batches_tbody.innerHTML,/계수 0.3/);
    const select=elements['batch-select'];
    select.value='육성사_batch_1';
    select.dispatchEvent(new Event('change'));
    assert.equal(elements.base_temp_input.value,24);
    assert.equal(vm.runInContext('chartContext.opt.f500_2.t',ctx),25);
    refresh(null);
    assert.equal(vm.runInContext('chartContext',ctx),null);
    refresh(6);
    assert.equal(vm.runInContext('chartContext',ctx),null);
    publish(0.75);
    assert.match(elements.all_batches_tbody.innerHTML,/계수 0.75/);
    assert.equal(vm.runInContext('chartContext.opt.coefficient',ctx),0.75);
    const before=vm.runInContext('chartContext.opt.minRequiredCMH',ctx);
    publish(null);
    assert.equal(vm.runInContext('chartContext.opt.coefficient',ctx),0.5);
    assert.ok(vm.runInContext('chartContext.opt.minRequiredCMH',ctx)<before);
    assert.match(elements.stepTable.innerHTML,/℃/);
});
