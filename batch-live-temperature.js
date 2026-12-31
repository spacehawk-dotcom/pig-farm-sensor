(function (root) {
    'use strict';
    let readings = {}, status = 'loading', connected = false, started = false;
    const MAX_AGE_MS = 15 * 60 * 1000;
    function growerEntity(sensor) {
        const batch = /^육성_([1-7])배치$/.exec(sensor)?.[1];
        return batch ? `sensor.kunok_grower_${batch}_ch1_temperature` : null;
    }

    function classify(reading, connection, now = Date.now(), sensor) {
        if (!connection) return {state: 'connection', text: '앱 데이터 연결 확인 필요'};
        const expected = growerEntity(sensor);
        if (reading?.temperatureSource !== 'kunok-ch1' || !expected || reading.temperatureEntity !== expected)
            return {state: 'unknown', text: '근옥 CH1 센서 확인 필요'};
        const time = reading?.temperatureMeasuredAt;
        if (!Number.isFinite(time) || time > now + 30000)
            return {state: 'unknown', text: '본체 수신 시각 확인 불가'};
        if (now - time >= MAX_AGE_MS) return {state: 'stale', text: '15분 이상 온도 수신 없음'};
        const raw = reading?.temp;
        if (!['string', 'number'].includes(typeof raw) || String(raw).trim() === '' || !Number.isFinite(Number(raw)))
            return {state: 'unknown', text: '온도 수신 확인 불가'};
        return {state: 'ok', text: '근옥 CH1 실측 온도'};
    }

    function refreshWarning() {
        const banner = document.getElementById('grower-temperature-warning');
        if (!banner) return;
        let text = '', state = 'unknown';
        if (status === 'loading') text = '육성 온도 수신 상태 확인 중';
        else if (status === 'error' || !connected) text = '온도 경고 확인 불가 · 앱 데이터 연결을 확인하세요.';
        else {
            const stale = [], unknown = [];
            for (let n = 1; n <= 7; n++) {
                const sensor = `육성_${n}배치`;
                const result = classify(readings[sensor], true, Date.now(), sensor);
                if (result.state === 'stale') stale.push(n);
                else if (result.state !== 'ok') unknown.push(n);
            }
            if (stale.length) {state = 'stale'; text = `육성 ${stale.join('·')}배치 · 15분 이상 온도 수신 없음. 전원·LAN 연결을 확인하세요.`;}
            if (unknown.length) text += `${text ? ' ' : ''}육성 ${unknown.join('·')}배치 · 수신 상태 확인 불가.`;
        }
        banner.hidden = !text;
        banner.dataset.state = state;
        const label = document.getElementById('grower-temperature-warning-text');
        if (label.textContent !== text) label.textContent = text;
    }

    function refresh() {
        document.querySelectorAll('[data-batch-temperature]').forEach(node => {
            const sensor = node.dataset.batchTemperature;
            const reading = readings[sensor];
            const raw = reading?.temp;
            const valid = (typeof raw === 'number' || typeof raw === 'string') &&
                String(raw).trim() !== '' && Number.isFinite(Number(raw));
            const grower = !!growerEntity(sensor);
            const health = grower ? classify(reading, connected && status === 'ready', Date.now(), sensor) : null;
            const available = status === 'ready' && valid && (!grower || health.state === 'ok');
            const label = available ? Number(raw).toFixed(1) + '℃' : '--℃';
            const detail = status === 'error' ? '온도 연결 실패' : status === 'loading' ? '온도 수신 중' : health ? health.text :
                !connected ? '연결 끊김 · 마지막 수신값' : !valid ? '온도 데이터 없음' : '실시간 온도';
            node.textContent = label;
            node.className = 'batch-live-temperature' + (available && connected ? ' is-ready' : health?.state === 'stale' ? ' is-stale' : '');
            node.title = `${sensor.replace('_', ' ')} · ${detail}${reading?.timestamp ? ' · 측정: ' + reading.timestamp : ''}`;
            node.setAttribute('aria-label', `${sensor.replace('_', ' ')} ${label} · ${detail}`);
        });
        refreshWarning();
    }

    function start(database) {
        if (started) return;
        started = true;
        const fail = error => {
            console.error('배치 실시간 온도 연결 실패:', error);
            status = 'error';
            refresh();
        };
        try {
            database.ref('.info/connected').on('value', snapshot => {
                connected = snapshot.val() === true;
                refresh();
            }, fail);
            database.ref('sensor_logs').on('value', snapshot => {
                readings = snapshot.val() || {};
                status = 'ready';
                refresh();
            }, fail);
            root.setInterval(refresh, 15000);
            document.addEventListener('visibilitychange', refresh);
        } catch (error) { fail(error); }
    }

    root.BatchLiveTemperature = { start, refresh, classify, growerEntity };
    if (typeof module !== 'undefined' && module.exports) module.exports = {classify, growerEntity};
})(typeof window === 'undefined' ? globalThis : window);
