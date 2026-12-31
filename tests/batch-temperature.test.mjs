import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import VentCore from '../simulation-core.js';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const now = Date.parse('2026-12-31T16:50:00+09:00');
const zone = n => '육성_' + n + '배치';
const sample = (n, at = now) => ({
    temp: 18 + n, temperatureSource: 'kunok-ch1',
    temperatureEntity: 'sensor.kunok_grower_' + n + '_ch1_temperature',
    temperatureMeasuredAt: at
});

function fixture() {
    const nodes = [...Array.from({length: 7}, (_, i) => zone(i + 1)), '이유_1배치']
        .map(batchTemperature => ({dataset: {batchTemperature}, setAttribute() {}}));
    const banner = {dataset: {}}, label = {}, status = {}, listeners = {};
    const elements = {'grower-temperature-warning': banner, 'grower-temperature-warning-text': label,
        'batch-temp-status': status, 'batch-temp-chart': {}, 'batch-temp-period': {value: 24}};
    const window = {VentCore, setInterval() {}, Chart: class {
        constructor(_, config) { window.lines = config.data.datasets; }
        destroy() {}
    }};
    const document = {querySelectorAll: () => nodes, getElementById: id => elements[id], addEventListener() {}};
    const ctx = vm.createContext({window, document, Date: {now: () => now}});
    for (const file of ['batch-live-temperature.js', 'batch-temperature-chart.js'])
        vm.runInContext(read(file), ctx, {filename: file});
    window.BatchLiveTemperature.start({ref: path => ({on(_, callback) { listeners[path] = callback; }})});
    const update = (path, value) => listeners[path]({val: () => value});
    update('.info/connected', true);
    return {nodes, window, update, banner, label, status};
}

test('육성 1~7은 같은 번호의 근옥 CH1 실측값만 표시하고 이유 온도는 유지', () => {
    const {nodes, update, banner, label} = fixture();
    const readings = Object.fromEntries(nodes.slice(0,7).map((_,i) => [zone(i+1), sample(i+1)]));
    readings['이유_1배치'] = {temp: '26.1'};
    update('sensor_logs', readings);
    assert.equal(banner.hidden, true);
    for (let i=0; i<7; i++) {
        assert.equal(nodes[i].textContent, (19+i)+'.0℃');
        assert.match(nodes[i].title, /근옥 CH1/);
    }
    readings[zone(1)] = sample(2);
    readings[zone(2)].temperatureSource = 'tuya';
    readings[zone(3)].temperatureEntity = 'sensor.kunok_grower_3_ch1_set_temperature';
    readings[zone(4)].temperatureEntity = 'sensor.kunok_grower_4_ch2_temperature';
    delete readings[zone(5)].temperatureEntity;
    readings[zone(6)] = sample(6, now - 900000);
    readings[zone(7)].temp = 0;
    update('sensor_logs', readings);
    assert.ok(nodes.slice(0,6).every(n => n.textContent === '--℃'));
    assert.match(label.textContent, /6배치.*15분/);
    assert.equal(nodes[6].textContent, '0.0℃');
    assert.equal(nodes[7].textContent, '26.1℃');
    update('.info/connected', false);
    assert.equal(nodes[6].textContent, '--℃');
});

test('상세 그래프는 근옥 측정 시각 기준으로 중복을 제거하고 외기와 이유 기록은 보존', () => {
    const {window, status} = fixture();
    const at = now - 3600000;
    const history = [sample(1,at), sample(1,at), sample(2,at), {temp: 38}, sample(1,at-900000)]
        .map((reading,i) => ({time: at+i*60000, data: {[zone(1)]: reading, '외부온도': {temp: i}, '이유_1배치': {temp: 27}}}));
    const render = (type,rows) => window.BatchTemperatureChart.render({type,id:1},{t1:24},rows,'ready');
    render('육성사',history);
    assert.match(window.lines[0].label,/근옥 CH1/);
    assert.deepEqual(Array.from(window.lines[0].data,p=>[p.x,p.y]),[[at,19]]);
    assert.deepEqual(Array.from(window.lines[2].data,p=>p.x),history.map(r=>r.time));
    assert.equal(window.lines[1].data[0].y,24);
    render('육성사',history.slice(2));
    assert.match(status.textContent,/근옥 CH1 실측 기록이 없습니다/);
    render('이유사',history);
    assert.doesNotMatch(window.lines[0].label,/근옥/);
    assert.equal(window.lines[0].data.length,5);
});
