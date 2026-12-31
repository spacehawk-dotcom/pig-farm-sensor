// Firebase session, read-only latest measurements. No HA credentials or control requests.
(function (root) {
  'use strict';

  const FRESH = 15 * 60 * 1000;
  const zones = ['외부온도', ...Array.from({length:7},(_,i)=>`육성_${i+1}배치`), ...Array.from({length:5},(_,i)=>`이유_${i+1}배치`)];
  const numeric = value => (typeof value === 'number' || typeof value === 'string') && String(value).trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  function measuredAt(value) {
    if (typeof value !== 'string') return null;
    // Existing exporter writes Korean local dates. Parse explicitly, independent of phone timezone.
    const match = value.match(/^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(오전|오후)\s*(\d{1,2}):(\d{2}):(\d{2})$/);
    if (!match) return null;
    const [,y,m,d,period,h,minute,second] = match;
    if (+m<1 || +m>12 || +d<1 || +d>31 || +h<1 || +h>12 || +minute>59 || +second>59) return null;
    const hour = +h % 12 + (period === '오후' ? 12 : 0);
    const stamp = Date.UTC(+y,+m-1,+d,hour,+minute,+second)-9*3600000;
    const check = new Date(stamp+9*3600000);
    return check.getUTCMonth()===+m-1 && check.getUTCDate()===+d ? stamp : null;
  }
  function currentRows(data, now=Date.now()) {
    const rows = {};
    for (const zone of zones) {
      const value = data?.[zone];
      const grower = zone.startsWith('육성_');
      const measured = grower ? (typeof value?.temperatureMeasuredAt === 'number' ? value.temperatureMeasuredAt : null) : measuredAt(value?.timestamp);
      const validSource = !grower || value?.temperatureSource === 'kunok-ch1';
      const validTime = measured !== null && Number.isFinite(measured) && measured <= now+30000;
      const stale = !validTime || now-measured >= FRESH || !validSource;
      const temp = numeric(value?.temp), humi = numeric(value?.humi);
      rows[zone] = {
        temp: stale ? '--' : temp ?? '--', humi: stale ? '--' : humi ?? '--', stale,
        temperatureSource: grower ? 'kunok-ch1' : 'ha', temperatureMeasuredAt: measured,
        timestamp: !validTime || !validSource ? '수신 시각·센서 확인 필요' :
          new Date(measured).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}) + (stale ? ' · 수신 지연' : '')
      };
    }
    return rows;
  }
  if (typeof module !== 'undefined' && module.exports) {module.exports={currentRows,measuredAt}; return;}
  if (root.FarmWinchHistory.local) return;
  let state={status:'idle',rows:{},checkedAt:null,error:'',source:'public'}, timer, loading=false;
  function announce(){document.dispatchEvent(new Event('ha-temperature-updated'));}
  async function refresh(){
    if(loading || document.hidden) return;
    loading=true;
    try {
      // Use the signed-in SDK connection. Keep freshness checks on cached readings.
      let timeout;
      const snapshot=await Promise.race([
        root.firebase.database().ref('sensor_logs').get(),
        new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('온도 조회 지연')),10000);})
      ]).finally(()=>clearTimeout(timeout));
      const data=snapshot.val();
      if(!data || typeof data!=='object' || Array.isArray(data) || !zones.some(zone=>data[zone])) throw Error('온도 데이터가 없습니다.');
      state={status:'ready',rows:currentRows(data),checkedAt:Date.now(),error:'',source:'public'};
    } catch(error){
      state={...state,status:'error',rows:currentRows(null),error:'온도 연결 실패 · 인터넷 연결과 수집 상태를 확인하세요.'};
    } finally {loading=false;announce();}
  }
  function start(){clearInterval(timer);if(document.hidden)return;refresh();timer=setInterval(refresh,30000);}
  root.FarmTemperature={start,refresh,getState:()=>state};
  document.addEventListener('visibilitychange',start);
  window.addEventListener('pagehide',()=>clearInterval(timer));
})(typeof window==='undefined'?globalThis:window);
