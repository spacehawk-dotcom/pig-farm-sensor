// Read-only HA history transport. No relay commands and no cloud history mirror.
(() => {
  'use strict';
  const HA = 'http://homeassistant.tail27954d.ts.net';
  const PAGE = '/local/sungam-env.html';
  const TOKEN = 'sungam-winch-session-v1';
  const FLOW = 'sungam-env-login-v1';
  const AUTH_ERROR = 'sungam-env-login-error-v1';
  const local = location.pathname === PAGE && location.origin === HA;
  const states = new Map();
  let token = null, refreshPromise = null, active = null, timer = null;
  let authError = '';
  let batch = new URLSearchParams(location.search).get('batch');
  const validBatch = id => /^[1-7]$/.test(String(id));
  const notify = () => document.dispatchEvent(new Event('winch-history-updated'));
  const save = value => {
    if (value) token = window.FarmHAAuth.save(value);
    else { window.FarmHAAuth.clear(); token = null; }
  };
  const request = (url, options = {}) => fetch(url, {
    ...options, cache: 'no-store', signal: AbortSignal.timeout(15000)
  });
  function getState(id) {
    return states.get(String(id)) || { status: token ? 'idle' : 'login_required', history: null, error: authError };
  }
  async function login() {
    if (!local) return;
    try {
      const state = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
      const flow = { state, at: Date.now(), batch: active || batch };
      const url = new URL('/auth/authorize', location.origin);
      url.search = new URLSearchParams({ response_type: 'code', client_id: location.origin + '/', redirect_uri: location.origin + PAGE, state });
      if (crypto.subtle) {
        try {
          const meta = await fetch('/.well-known/oauth-authorization-server', { signal: AbortSignal.timeout(4000) }).then(r => r.json());
          if (meta.code_challenge_methods_supported?.includes('S256')) {
            flow.verifier = Array.from(crypto.getRandomValues(new Uint8Array(48)), n => n.toString(16).padStart(2, '0')).join('');
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(flow.verifier));
            url.searchParams.set('code_challenge', btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
            url.searchParams.set('code_challenge_method', 'S256');
          }
        } catch { /* Older HA versions use the authorization-code flow. */ }
      }
      sessionStorage.setItem(FLOW, JSON.stringify(flow));
      sessionStorage.removeItem(AUTH_ERROR);
      location.assign(url.href);
    } catch {
      states.set(String(active), { status: 'error', history: null, error: '로그인 준비 실패 · 브라우저의 세션 저장소를 확인하세요.' });
      notify();
    }
  }
  async function accessToken() {
    if (!token) throw Object.assign(Error('HA 로그인이 필요합니다.'), { login: true });
    if (token.expires > Date.now() + 30000) return token.access_token;
    if (!refreshPromise) refreshPromise = (async () => {
      const response = await request('/auth/token', { method: 'POST', body: new URLSearchParams({
        grant_type: 'refresh_token', refresh_token: token.refresh_token, client_id: location.origin + '/'
      }) });
      if (!response.ok) {
        if ([400, 401].includes(response.status)) { save(null); throw Object.assign(Error('HA 로그인이 만료되었습니다.'), { login: true }); }
        throw Error('HA 로그인 갱신 응답을 받지 못했습니다.');
      }
      const data = await response.json();
      save({ ...token, ...data, expires: Date.now() + data.expires_in * 1000 });
      return token.access_token;
    })().finally(() => { refreshPromise = null; });
    return refreshPromise;
  }
  const ready = (async () => {
    if (!local) return;
    try {
      const q = new URLSearchParams(location.search);
      if (q.has('code') || q.has('error')) {
        const flow = JSON.parse(sessionStorage.getItem(FLOW) || 'null');
        sessionStorage.removeItem(FLOW);
        if (validBatch(flow?.batch)) batch = String(flow.batch);
        history.replaceState(null, '', PAGE + (validBatch(batch) ? '?batch=' + batch : ''));
        const age = Date.now() - flow?.at;
        if (q.has('error')) throw Error('HA 로그인이 취소되었거나 거절되었습니다.');
        if (!flow || flow.state !== q.get('state') || !Number.isFinite(age) || age < 0) throw Error('로그인 요청을 확인할 수 없습니다. 같은 탭에서 HA 로그인을 다시 진행하세요.');
        if (age >= 600000) throw Error('로그인 대기 시간이 10분을 넘었습니다. HA 로그인을 다시 진행하세요.');
        const body = new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), client_id: location.origin + '/' });
        if (flow.verifier) body.set('code_verifier', flow.verifier);
        const response = await request('/auth/token', { method: 'POST', body });
        if (!response.ok) throw Error('HA 로그인 결과를 저장하지 못했습니다 (HTTP '+response.status+'). 다시 로그인하세요.');
        const data = await response.json();
        if (!data.access_token || !data.refresh_token || !Number.isFinite(data.expires_in)) throw Error('HA 로그인 응답 형식을 확인할 수 없습니다.');
        token = window.FarmHAAuth.accept({ ...data, hassUrl: location.origin, clientId: location.origin + '/', expires: Date.now() + data.expires_in * 1000 });
        sessionStorage.removeItem(AUTH_ERROR);
      } else {
        authError = sessionStorage.getItem(AUTH_ERROR) || '';
        const saved = window.FarmHAAuth.load(TOKEN);
        if (saved?.hassUrl === location.origin && saved?.clientId === location.origin + '/' && saved?.access_token && saved?.refresh_token) token = saved;
      }
    } catch (error) {
      authError = error.name === 'TimeoutError' || error instanceof TypeError ? 'HA 로그인 응답을 받지 못했습니다. Tailscale 연결을 확인한 뒤 다시 로그인하세요.' : error.message;
      token = null;
      try { sessionStorage.setItem(AUTH_ERROR, authError); } catch {}
    }
    notify();
  })();
  async function load(id) {
    id = String(id);
    if (!local || !validBatch(id)) return;
    await ready;
    const previous = getState(id);
    if (previous.status === 'loading') return;
    if (!token) { states.set(id, { ...previous, status: 'login_required' }); notify(); return; }
    states.set(id, { ...previous, status: 'loading', error: null }); notify();
    try {
      const access = await accessToken();
      const response = await request('/api/sungam_winch/direct', {
        method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'status', batchId: id })
      });
      if (response.status === 401) { save(null); throw Object.assign(Error('HA 로그인이 만료되었습니다.'), { login: true }); }
      if (response.status === 403) throw Error('HA 관리자 계정으로 로그인해야 기록을 조회할 수 있습니다.');
      if (!response.ok) throw Error('HA 조회 실패 (' + response.status + ')');
      const data = await response.json();
      if (data.batchId !== id || !Array.isArray(data.signalHistory)) throw Error('HA 신호 기록 응답 형식을 확인할 수 없습니다.');
      states.set(id, { status: 'ready', history: data.signalHistory, checkedAt: Date.now() });
    } catch (error) {
      states.set(id, { ...previous, status: error.login ? 'login_required' : 'error', error: error.name === 'TimeoutError' || error instanceof TypeError ? 'HA 연결을 확인하세요. Tailscale 연결 후 다시 조회할 수 있습니다.' : error.message });
    }
    notify();
  }
  function schedule() {
    clearInterval(timer); timer = null;
    if (!local || !active || document.hidden) return;
    load(active);
    timer = setInterval(() => load(active), 30000);
  }
  function select(id) { active = validBatch(id) ? String(id) : null; schedule(); }
  async function readApi(path) {
    if (!local) throw Error('Tailscale 연결 후 HA 온도 화면을 열어 주세요.');
    await ready;
    const access = await accessToken();
    const response = await request(path, { headers: { Authorization: 'Bearer ' + access } });
    if (response.status === 401) { save(null); notify(); throw Object.assign(Error('HA 로그인이 만료되었습니다.'), { login: true }); }
    if (response.status === 403) throw Error('이 HA 계정에 센서 기록 조회 권한이 없습니다.');
    if (!response.ok) throw Error('HA 온도 조회 실패 (HTTP ' + response.status + ')');
    const data = await response.json();
    if (!Array.isArray(data)) throw Error('HA 온도 응답 형식을 확인할 수 없습니다.');
    return data;
  }
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('pagehide', () => clearInterval(timer));
  window.FarmWinchHistory = {
    local, ready, login, select, load, getState,
    readStates: () => readApi('/api/states'),
    readHistory(ids, start, end) {
      if (!Array.isArray(ids) || !ids.length || ids.length > 4 || ids.some(id => !/^sensor\.[a-z0-9_]+$/.test(id)) ||
          !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end-start > 86400001) throw Error('HA 기록 조회 범위가 올바르지 않습니다.');
      const query = new URLSearchParams({filter_entity_id: [...new Set(ids)].join(','), end_time: new Date(end).toISOString(), significant_changes_only: '0'});
      return readApi('/api/history/period/' + encodeURIComponent(new Date(start).toISOString()) + '?' + query);
    },
    initialBatch: () => validBatch(batch) ? batch : null,
    url: id => HA + PAGE + '?v=20261210-shared-login1' + (validBatch(id) ? '&batch=' + id : ''),
    getSignalHistory: id => getState(id).history,
    async logout() {
      const previous=token; save(null); states.clear(); notify();
      window.FarmTemperature?.refresh();
      if(previous?.refresh_token) {
        try { await request('/auth/revoke',{method:'POST',body:new URLSearchParams({token:previous.refresh_token})}); } catch {}
      }
    }
  };
})();
