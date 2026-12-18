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
        if (Number(raw) === 0) return {state: 'zero', text: '전류 없음 · 확인 필요'};
        return {state: 'ok', text: '전류 감지'};
    }
    function mixerState(record, connected, now = Date.now()) {
        const stamp = record?.observedAt;
        if (!connected || !Number.isFinite(stamp) || now - stamp < -30000 ||
            now - stamp >= 3 * 60 * 1000) return 'unavailable';
        return record.status === 'ok' || record.status === 'alert' ? record.status : 'unavailable';
    }
    let started = false, record = null, mixer = null, connected = false;
    function showLight(id, name, state, label) {
        const link = root.document.getElementById(id);
        if (!link) return;
        link.dataset.state = state;
        link.title = name + ' ' + label + ' · 시설 관리 열기';
        link.setAttribute('aria-label', link.title);
    }
    function refresh() {
        const pump = classify(record, connected);
        showLight('pump-status', '심정펌프', pump.state, pump.text);
        const state = mixerState(mixer, connected);
        const label = {ok: '전류 정상', alert: '전류 이상', unavailable: '수신 확인 필요'}[state];
        showLight('mixer-status', '기액혼합기 02', state, label);
    }
    function start(database) {
        if (started) return;
        started = true;
        function watch(path, set) {
            const update = value => { set(value); refresh(); };
            try { database.ref(path).on('value', s => update(s.val()), () => update(null)); }
            catch (_) { update(null); }
        }
        watch('.info/connected', value => { connected = value === true; });
        watch('facility_logs/well_pump', value => { record = value; });
        watch('facility_logs/mixer02', value => { mixer = value; });
        root.setInterval(refresh, 15000);
        root.document.addEventListener('visibilitychange', refresh);
    }
    root.FarmPumpStatus = {start, classify, mixerState};
})(typeof window === 'undefined' ? globalThis : window);
