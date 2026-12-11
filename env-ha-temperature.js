// Read-only current states and Recorder history, served from the HA origin.
(function (root) {
  'use strict';
  const DAY = 86400000, FRESH = 900000;
  const number = value => value == null || String(value).trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  const stamp = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
  const koreanTime = time => new Date(time).toLocaleString('ko-KR', {timeZone: 'Asia/Seoul'});
  const isKunok = id => /^sensor\.kunok_grower_[1-7]_ch1_temperature$/.test(id);
  function validateMap(mapping) {
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || Object.keys(mapping).length !== 13) throw Error('HA 온도 센서 연결표를 확인하세요.');
    for (const [name, fields] of Object.entries(mapping)) {
      if (!/^(외부온도|(?:육성_[1-7]|이유_[1-5])배치)$/.test(name) || !fields ||
          Object.keys(fields).some(key => !['temp','humi'].includes(key)) ||
          !['temp','humi'].every(key => /^sensor\.[a-z0-9_]+$/.test(fields[key]))) throw Error('HA 온도 센서 연결표 형식 오류');
    }
    return mapping;
  }
  function currentRows(mapping, entities, now) {
    const byId = new Map(entities.map(entity => [entity.entity_id, entity]));
    const rows = {};
    for (const [zone, fields] of Object.entries(mapping)) {
      const temp = byId.get(fields.temp), humi = byId.get(fields.humi);
      const kunok = isKunok(fields.temp);
      const measured = stamp(kunok ? temp?.attributes?.source_updated_at : temp?.last_updated);
      const stale = kunok && (measured === null || now - measured > FRESH || measured - now > 30000);
      rows[zone] = {temp: stale ? '--' : number(temp?.state) ?? '--', humi: number(humi?.state) ?? '--',
        timestamp: measured === null ? 'HA 수신 시각 확인 필요' : koreanTime(measured) + (stale ? ' · 수신 지연' : ''),
        temperatureSource: kunok ? 'kunok-ch1' : 'ha', temperatureEntity: fields.temp,
        temperatureMeasuredAt: measured, stale};
    }
    return rows;
  }
  function historyRows(mapping, zone, groups, start, end) {
    const fields = mapping[zone];
    if (!fields) throw Error('등록되지 않은 돈방입니다.');
    const series = new Map();
    for (const group of groups) {
      if (!Array.isArray(group) || !group.length) continue;
      const id = group[0].entity_id;
      const rows = series.get(id) || [];
      for (const state of group) {
        const time = stamp(state.last_updated || state.last_changed);
        if (time !== null) rows.push({time, value: number(state.state), state});
      }
      series.set(id, rows.sort((a,b) => a.time-b.time));
    }
    const logs = {}, outdoorId = mapping['외부온도']?.temp;
    function at(id, time) {
      const rows = series.get(id) || [];
      let lo = 0, hi = rows.length;
      while (lo < hi) {const mid = (lo+hi) >>> 1; if (rows[mid].time <= time) lo = mid+1; else hi = mid;}
      return lo ? rows[lo-1].value : null;
    }
    const kunok = isKunok(fields.temp);
    for (const row of series.get(fields.temp) || []) {
      if (row.time < start || row.time > end) continue;
      const source = stamp(row.state.attributes?.source_updated_at);
      // Never turn an old carried-forward Kunok state into a new measurement.
      const invalid = kunok && (source === null || row.time-source > FRESH || source-row.time > 30000);
      const time = kunok && !invalid && row.value !== null ? source : row.time;
      if (time < start || time > end) continue;
      const value = invalid ? null : row.value;
      const record = {temp:value, humi:at(fields.humi,row.time), timestamp:koreanTime(time), count:null};
      logs[String(time)] = {[zone]:record};
      if (zone !== '외부온도') logs[String(time)]['외부온도'] = {temp:at(outdoorId,row.time)};
    }
    return logs;
  }
  const model = {validateMap, currentRows, historyRows};
  if (typeof module !== 'undefined' && module.exports) {module.exports = model; return;}
  const transport = root.FarmWinchHistory;
  if (!transport.local) return; // Public latest-value reader is installed separately.
  let mapping, mapPromise, timer, loading = false;
  let state = {status:'idle', rows:{}, error:'', checkedAt:null};
  function announce() {document.dispatchEvent(new Event('ha-temperature-updated'));}
  async function getMap() {
    if (!transport.local) throw Error('HA 온도 화면에서 확인해 주세요.');
    if (!mapPromise) mapPromise = fetch('/local/sungam-env-sensors.json?v=20261210-temperature-ha1', {cache:'no-store',signal:AbortSignal.timeout(10000)})
      .then(async response => {if (!response.ok) throw Error('HA 센서 연결표를 읽지 못했습니다.'); return validateMap(await response.json());})
      .then(value => mapping=value).catch(error => {mapPromise=null; throw error;});
    return mapPromise;
  }
  async function refresh() {
    if (loading || !transport.local || document.hidden) return;
    loading = true;
    try {
      await transport.ready;
      const [map, entities] = await Promise.all([getMap(),transport.readStates()]);
      state = {status:'ready',rows:currentRows(map,entities,Date.now()),checkedAt:Date.now(),error:''};
    } catch (error) {
      state = {...state,...(error.login?{rows:{},checkedAt:null}:{}),status:error.login?'login_required':'error',error:error.login?error.message:'HA 온도 연결 실패 · '+error.message};
    } finally {loading=false; announce();}
  }
  function schedule() {
    clearInterval(timer);
    if (!transport.local || document.hidden) return;
    refresh(); timer=setInterval(refresh,30000);
  }
  async function history(zone,start,end,cancelled=()=>false) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end-start>31*DAY) throw Error('한 번에 최대 31일 범위로 조회해 주세요.');
    const map=await getMap(), fields=map[zone];
    if (!fields) throw Error('등록되지 않은 돈방입니다.');
    const ids=[...new Set([fields.temp,fields.humi,map['외부온도'].temp])], logs={};
    for (let cursor=start;cursor<end;cursor+=DAY) {
      if (cancelled()) return null;
      const next=Math.min(cursor+DAY,end);
      const groups=await transport.readHistory(ids,cursor,next);
      if (cancelled()) return null;
      Object.assign(logs,historyRows(map,zone,groups,cursor,next));
    }
    return logs;
  }
  root.FarmTemperature = {refresh,history,getState:()=>state,start:schedule};
  document.addEventListener('visibilitychange',schedule);
  window.addEventListener('pagehide',()=>clearInterval(timer));
})(typeof window !== 'undefined' ? window : globalThis);
