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
        const amps = Number(raw).toLocaleString('ko-KR', {maximumFractionDigits: 3}) + 'A';
        if (Number(raw) === 0) return {state: 'zero', amps, text: '0A · 전류 확인 필요'};
        return {state: 'ok', amps, text: amps + ' · 전류 수신 중'};
    }
    function mixerState(record, connected, now = Date.now()) {
        const stamp = record?.observedAt;
        if (!connected || !Number.isFinite(stamp) || now - stamp < -30000 ||
            now - stamp >= 3 * 60 * 1000) return 'unavailable';
        return record.status === 'ok' || record.status === 'alert' ? record.status : 'unavailable';
    }
    let started = false, record = null, mixer = null, connected = false;
    function refresh() {
        const card = root.document.getElementById('pump-status');
        if (card) {
            const result = classify(record, connected);
            card.dataset.state = result.state;
            root.document.getElementById('pump-status-text').textContent = result.amps ?? '—';
            card.setAttribute('aria-label', '심정펌프 ' + result.text + ' · 시설 관리 열기');
        }
        const link = root.document.getElementById('mixer-status');
        if (link) {
            const state = mixerState(mixer, connected);
            const label = {ok: '전류 정상', alert: '전류 이상', unavailable: '수신 확인 필요'}[state];
            link.dataset.state = state;
            link.title = '기액혼합기 02 ' + label + ' · 시설 관리 열기';
            link.setAttribute('aria-label', link.title);
        }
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
