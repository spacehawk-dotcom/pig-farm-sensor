import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import FarmVentilation from '../ventilation.js';

const html = readFileSync(new URL('../env.html', import.meta.url), 'utf8');
const code = html.slice(html.indexOf('function extractFarmInfo('), html.indexOf('function fixHumidity('));
const midnight = Date.parse('2026-12-20T00:00:00+09:00');

function fixture() {
    const ctx = vm.createContext({FarmVentilation, farmData:{}, Date:{now:()=>midnight}});
    vm.runInContext(code, ctx);
    return ctx;
}

test('grower and nursery cards use occupied pens, not the earliest date or a stale total', () => {
    const {farmData, batchLabel, zoneFarmInfo} = fixture();
    for (const zone of ['육성_7배치', '이유_5배치']) {
        farmData[zone] = {penDetails:[0,10,30], penDates:['2026-01-01','2026-12-02','2026-12-10'], pigs:999};
        assert.equal(batchLabel(zoneFarmInfo(zone)), '평균 32일령 · 40두');
        farmData[zone].penDetails[1] = 0;
        assert.equal(batchLabel(zoneFarmInfo(zone)), '평균 30일령 · 30두');
        farmData[zone].penDetails[2] = 0;
        assert.equal(batchLabel(zoneFarmInfo(zone)), '0두');
    }
    assert.equal(batchLabel(zoneFarmInfo('외부온도')), '');
    assert.equal(batchLabel(zoneFarmInfo('육성_1배치')), '');
});

test('missing age, real age of 30 days and the Korean midnight rollover stay distinct', () => {
    const {extractFarmInfo, batchLabel} = fixture();
    const label = (data, now=midnight) => batchLabel(extractFarmInfo(data, '이유사', now));
    assert.equal(label({pigs:10}), '평균 —일령 · 10두');
    assert.equal(label({pigs:10, avgAge:30}), '평균 30일령 · 10두');
    const batch = {penDetails:[10], penDates:[null], weaningDate:'2026-12-10'};
    assert.equal(label(batch, midnight-1), '평균 29일령 · 10두');
    assert.equal(label(batch), '평균 30일령 · 10두');
});
