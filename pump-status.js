(function (root) {
    'use strict';
    const MAX_AGE_MS = 7 * 60 * 1000;
    function classify(record, connected, now = Date.now()) {
        if (!connected) return {state: 'unavailable', text: '연결 끊김 · 확인 필요'};
        if (!record) return {state: 'unavailable', text: '전류 데이터 없음'};
        const raw = record.current;
        const valid = (typeof raw === 'number' || typeof raw === 'string') &&
            String(raw).trim() !== '' && Number.isFinite(Number(raw)) && Number(raw) >= 0;
        if (record.available !== true || record.unit !== 'A' || !valid)
            return {state: 'unavailable', text: '전류 수신 불가'};
        const age = now - record.observedAt;
        if (typeof record.observedAt !== 'number' || !Number.isFinite(age) || age < -30000 || age >= MAX_AGE_MS)
            return {state: 'unavailable', text: '전류 수신 지연'};
        if (Number(raw) === 0) return {state: 'zero', text: '0A · 전류 확인 필요'};
        return {state: 'ok', text: Number(raw).toLocaleString('ko-KR', {maximumFractionDigits: 3}) + 'A · 전류 수신 중'};
    }
    let started = false, record = null, connected = false, failed = false;
    function refresh() {
        const card = root.document.getElementById('pump-status');
        if (!card) return;
        const result = failed ? {state: 'unavailable', text: '전류 연결 실패'} : classify(record, connected);
        card.dataset.state = result.state;
        root.document.getElementById('pump-status-text').textContent = result.text;
        card.setAttribute('aria-label', '심정펌프 ' + result.text + ' · 시설 관리 열기');
    }
    function start(database) {
        if (started) return;
        started = true;
        const fail = () => { failed = true; refresh(); };
        try {
            database.ref('.info/connected').on('value', s => { connected = s.val() === true; refresh(); }, fail);
            database.ref('facility_logs/well_pump').on('value', s => { record = s.val(); failed = false; refresh(); }, fail);
            root.setInterval(refresh, 15000);
            root.document.addEventListener('visibilitychange', refresh);
        } catch (_) { fail(); }
    }
    root.FarmPumpStatus = {start, classify};
})(typeof window === 'undefined' ? globalThis : window);
