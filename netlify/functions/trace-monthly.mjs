import trace from '../../trace-month.js';
import source from '../../trace-source.js';

// UTC 15시는 한국 다음 날 0시. 첫 시도 실패 시 1시간 이내에 같은 시점으로 재조회한다.
export const config = {schedule: '2,17,42 15 28-31 * *'};

export async function closeMonth(now, load = source.load, request = fetch) {
    const today = trace.today(now);
    if (!today.endsWith('-01')) return 'skip';
    const asOf = trace.shift(today,-1);
    const month = asOf.slice(0,7);
    const path = source.farm + '/trace_months';
    const saved = await request(path + '/' + month, {cache:'no-store'});
    if (saved.ok) return 'exists';
    if (saved.status !== 404) throw new Error('Trace lookup '+saved.status);
    const readTime = asOf + 'T14:59:59.999999Z';
    const data = await load(readTime);
    const report = trace.summarize(data,asOf);
    const response = await request(path + '?documentId=' + month, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({fields:{
            readTime:{timestampValue:readTime},
            report:{stringValue:JSON.stringify(report)}
        }})
    });
    if (response.status === 409) return 'exists';
    if (!response.ok) throw new Error('Trace save '+response.status);
    return 'created';
}

export default async function () {
    console.log('trace-monthly',await closeMonth(new Date()));
}
