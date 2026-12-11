// Shared HA login for the farm's apps. No password storage and no tokens in URLs.
(() => {
  'use strict';
  const ORIGIN = 'http://homeassistant.tail27954d.ts.net';
  const KEY = 'sungam-ha-shared-session-v1';
  const LEGACY = ['sungam-cctv-session-v1','sungam-facilities-session-v1','sungam-winch-session-v1','sungam-kunok-session-v1','sungam-files-session-v1'];
  const allowed = location.origin === ORIGIN && /^\/local\/sungam-(?:cctv|facilities|env|winch|kunok|files)\.html$/.test(location.pathname);
  let revision, bound = false, reloading = false;
  const error = () => Object.assign(Error('공통 HA 로그인이 변경되었거나 만료되었습니다. 다시 로그인해 주세요.'), {login:true});
  function valid(data) {
    return !!data && data.hassUrl === ORIGIN && data.clientId === ORIGIN+'/' &&
      typeof data.access_token === 'string' && !!data.access_token &&
      typeof data.refresh_token === 'string' && !!data.refresh_token && Number.isFinite(data.expires);
  }
  function read() {
    if (!allowed) throw Error('Tailscale 연결 후 농장 HA 주소에서 열어 주세요.');
    let text;
    try { text = localStorage.getItem(KEY); }
    catch { throw Error('공통 로그인을 저장할 수 없습니다. 브라우저의 사이트 저장소 설정을 확인하세요.'); }
    if (text === null) return null;
    try {
      const record=JSON.parse(text);
      if(record.schema===1 && typeof record.revision==='string' && (record.data===null || valid(record.data))) return record;
    } catch {}
    // A broken record must never revive an older app-specific login.
    return {schema:1,revision:'invalid',data:null};
  }
  function dropLegacy() { for (const key of LEGACY) { try { sessionStorage.removeItem(key); } catch {} } }
  function write(data, nextRevision) {
    const record={schema:1,revision:nextRevision,data};
    try { localStorage.setItem(KEY,JSON.stringify(record)); }
    catch { throw Error('공통 로그인을 저장할 수 없습니다. 브라우저의 사이트 저장소 설정을 확인하세요.'); }
    revision=nextRevision; bound=true; dropLegacy(); return data;
  }
  function newRevision() { return Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join(''); }
  function load(legacyKey) {
    let record=read();
    if(record===null && LEGACY.includes(legacyKey)) {
      let old; try { old=JSON.parse(sessionStorage.getItem(legacyKey)||'null'); } catch {}
      if(valid(old)) { accept(old); record=read(); }
    }
    revision=record?.revision; bound=true;
    if(record) dropLegacy();
    return record?.data || null;
  }
  function accept(data) {
    read();
    if(!valid(data)) throw error();
    return write(data,newRevision());
  }
  function save(data) {
    if(!data) return clear();
    const current=read();
    if(!bound || !valid(data) || !current?.data || current.revision!==revision || current.data.refresh_token!==data.refresh_token) throw error();
    // Parallel tabs can finish refreshes in a different order.
    return write(current.data.expires > data.expires ? current.data : data,revision);
  }
  function clear() {
    const current=read();
    if(bound && current?.revision!==revision) return false;
    write(null,newRevision()); return true;
  }
  function checkSession() {
    if(!allowed || !bound || reloading) return;
    let current; try { current=read(); } catch { return; }
    if(current?.revision!==revision) {
      reloading=true;
      // Unloads WebSockets/players and stale account state in other open apps.
      location.reload();
    }
  }
  if(allowed) {
    window.addEventListener('storage',event=>{if(event.key===KEY || event.key===null)checkSession();});
    window.addEventListener('pageshow',checkSession);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkSession();});
  }
  window.FarmHAAuth={load,save,accept,clear};
})();
