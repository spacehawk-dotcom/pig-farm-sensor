(function(root) {
    'use strict';
    const common = typeof module === 'object' && module.exports;
    const trace = common ? require('./trace-month.js') : root.TraceMonth;
    const previous = month => trace.shift(month+'-01',-1).slice(0,7);
    const next = month => trace.shift(trace.lastDay(month),1).slice(0,7);
    const escape = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    const monthLabel = month => Number(month.slice(5))+'월';
    const shortDate = day => monthLabel(day.slice(0,7))+' '+Number(day.slice(8))+'일';
    const stockRows = [['total','총 사육두수'],['sows','실 모돈'],['gilts','후보돈'],['boars','웅돈'],
        ['piglets','자돈(~2개월)'],['growers','육성돈(~4개월)'],['finishers','비육돈']];
    const statsRows = [['matings','교배복수','복'],['farrowings','분만복수','복'],['weaningLitters','이유복수','복'],
        ['born','총산자수'],['nursing','포유두수'],['weaned','총이유두수'],['shipped','출하두수'],['feedKg','총사료','톤']];

    async function compare(month, today, source) {
        const months = [previous(month),month];
        const current = today.slice(0,7);
        const saved = await Promise.all(months.map(m => m === current ? null : source.archived(m)));
        const missing = months.filter((_,i)=>!saved[i]);
        const data = missing.length ? source.load(undefined,{from:missing[0]+'-01',until:next(missing.at(-1))+'-01'}) : null;
        return Promise.all(months.map(async (m,i)=>{
            if (saved[i]) {
                if (saved[i].asOf !== trace.lastDay(m) || saved[i].month !== m) throw new Error('Invalid saved month');
                return {...saved[i],saved:true};
            }
            if (m === current) return {...trace.summarize(await data,today),live:true};
            const [records,history] = await Promise.all([data,source.history(trace.lastDay(m))]);
            return trace.recover(records,m,history);
        }));
    }
    function render(pair) {
        const [a,b]=pair;
        const status = r => r.live ? '진행 중' : r.saved ? (r.recovered ? '복원·저장' : '말일 저장') : r.recovered ? '복원 전' : '재고 없음';
        const header = r => '<th scope="col">'+monthLabel(r.month)+'<small>'+status(r)+'</small></th>';
        const rows = (field,list) => list.map(([key,label,unit='두'])=>{
            const x=a[field]?.[key], y=b[field]?.[key];
            const diff = Number.isFinite(x) && Number.isFinite(y) ? y-x : null;
            const format = n => Number.isFinite(n) ? (unit==='톤'? n/1000:n).toLocaleString('ko-KR') : '—';
            const title = label.replace(/\(.+\)/, '<span class="age">$&</span>');
            return '<tr class="'+(key==='total'?'total':'')+'"><th scope="row">'+title+(field==='stock'?'':'<span class="unit">'+unit+'</span>')+'</th><td>'+format(x)+'</td><td>'+format(y)+'</td><td class="'+
                (diff>0?'up':diff<0?'down':'')+'">'+(diff>0?'+':'')+format(diff)+'</td></tr>';
        }).join('');
        const stock = [...stockRows];
        if (pair.some(r=>r.stock?.unknown)) stock.push(['unknown','일령 미확인']);
        const section = name=>'<tr class="group"><th colspan="4" scope="rowgroup">'+name+'</th></tr>';
        const notices = pair.map(r=>{
            const s=r.stock, notes=[];
            if (!s) notes.push('말일 재고가 없어 생산 기록만 표시합니다.');
            if (r.recovered) notes.push('일일 기록의 포유·이유사 '+s.legacyPiglet.toLocaleString('ko-KR')+'두와 육성사 '+s.legacyGrower.toLocaleString('ko-KR')+'두는 총 두수에 포함했습니다. 일령별 구분은 남아 있지 않습니다.');
            if (s?.unknown) notes.push('일령을 확인할 수 없는 돈방이 있습니다.');
            if (r.notes.some(n=>n.includes('제외했습니다'))) notes.push('일부 기록이 집계에서 제외됐습니다. 아래 세부 내용을 확인하세요.');
            return notes.length ? '<p><b>'+monthLabel(r.month)+'</b> · '+escape(notes.join(' '))+'</p>' : '';
        }).join('');
        const details = pair.map(r=>{
            const s=r.stock;
            const lines=[...(s ? ['임신사 후보돈 '+s.replacement+'두 + 후보사 '+s.giltBarn+'두'] : []),
                ...(Number.isFinite(s?.nursingPigs)?['포유 자돈 추정 '+s.nursingPigs+'두']:[]),...r.notes];
            return '<p><b>'+monthLabel(r.month)+'</b> · '+escape(lines.join(' · ')||'추가 정보 없음')+'</p>';
        }).join('');
        const total = Number.isFinite(b.stock?.total) ? b.stock.total.toLocaleString('ko-KR') : null;
        const hero = '<section class="farm-hero"><p>'+escape(b.month.slice(0,4)+'년 '+shortDate(b.asOf))+' 기준</p><h2>'+
            (total !== null ? '총 사육 <strong>'+total+'</strong>두' : '월말 재고 미확인')+'</h2></section>';
        return hero+'<section class="sheet"><div class="period"><strong>'+a.month.slice(0,4)+'년 '+shortDate(a.asOf)+' → '+
            (a.month.slice(0,4)===b.month.slice(0,4)?'':b.month.slice(0,4)+'년 ')+shortDate(b.asOf)+'</strong><span>'+(b.live?'전월 전체와 이번 달 누계':'두 달의 월말 기록')+'</span></div>'+
            '<table aria-label="월별 이력제 신고 비교표"><thead><tr><th scope="col">항목</th>'+header(a)+header(b)+'<th scope="col">증감</th></tr></thead>'+
            '<tbody>'+section('사육두수 (두)')+rows('stock',stock)+'</tbody><tbody>'+section('월간 생산 실적')+rows('stats',statsRows)+'</tbody></table></section>'+
            (notices?'<div class="note">'+notices+'</div>':'')+
            pair.map((r,i)=>r.recovered&&!r.saved ? '<button class="save" data-save="'+i+'">'+monthLabel(r.month)+' 복원 기록 저장</button>':'').join('')+
            '<details><summary>월별 세부 내용</summary>'+details+'</details>';
    }

    function start(doc,source) {
        const el=id=>doc.getElementById(id), input=el('month'), result=el('result'), message=el('message');
        let id=0;
        const notify = text=>{message.textContent=text;message.hidden=!text};
        async function show(month) {
            const ticket=++id, today=trace.today();
            input.max=today.slice(0,7);
            result.replaceChildren();
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month>input.max || month<input.min) {
                notify('이번 달까지의 기준월을 선택하세요.');return;
            }
            input.value=month;
            el('prev').disabled=month===input.min;
            el('next').disabled=month===input.max;
            notify('두 달의 기록을 불러오는 중입니다.');
            try {
                const pair=await compare(month,today,source);
                if(ticket!==id)return;
                result.innerHTML=render(pair);
                notify('');
                for(const btn of result.querySelectorAll('[data-save]')) {
                    btn.onclick=async()=>{
                        btn.disabled=true;
                        try {
                            await source.saveRecovered(pair[Number(btn.dataset.save)]);
                            if(ticket===id) await show(month);
                        } catch {
                            if(ticket===id){notify('저장을 확인하지 못했습니다. 새로고침 후 다시 확인하세요.');btn.disabled=false;}
                        }
                    };
                }
            } catch {
                if(ticket===id)notify('기록을 불러오지 못했습니다. 연결을 확인하고 새로고침을 눌러 주세요.');
            }
        }
        input.onchange=()=>show(input.value);
        el('today').onclick=()=>show(trace.today().slice(0,7));
        el('refresh').onclick=()=>show(input.value);
        el('prev').onclick=()=>input.value && show(previous(input.value));
        el('next').onclick=()=>input.value && show(next(input.value));
        return el('today').onclick();
    }
    if (common) module.exports={compare,render,start};
    else start(document,root.TraceSource);
})(globalThis);
