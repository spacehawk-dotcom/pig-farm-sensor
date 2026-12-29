(function(root) {
    'use strict';
    const CULL_LIMIT = 20;
    const THREE_LITTER_MAX = 30;
    const LOW_MAX = 9;
    const DAY = 86400000;
    const shift = (day, days) => new Date(Date.parse(day) + days * DAY).toISOString().slice(0,10);
    function count(value) {
        if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') return null;
        const n = Number(value);
        return Number.isInteger(n) && n >= 0 ? n : null;
    }
    function date(value) {
        const m = typeof value === 'string' && value.trim().match(/^(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})\.?$/);
        if (!m) return null;
        const d = new Date(Date.UTC(+m[1], +m[2]-1, +m[3]));
        return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2]-1 && d.getUTCDate() === +m[3] ? d.toISOString().slice(0,10) : null;
    }
    function record(r) {
        const full = date(r.date);
        const short = typeof r.date === 'string' && r.date.trim().match(/^(\d{1,2})[/.\-](\d{1,2})$/);
        const shortValid = short && date(`2000-${short[1]}-${short[2]}`) && Number(r.parity) > 0;
        const primary = Object.prototype.hasOwnProperty.call(r, 'total') ? r.total : r.totalBorn;
        const conflict = count(r.total) !== null && count(r.totalBorn) !== null && count(r.total) !== count(r.totalBorn);
        return {...r, full, day:full || (shortValid ? `${Number(short[1])}/${Number(short[2])} (연도 미기록)` : null), litter:conflict ? null : count(primary), conflict};
    }
    // History is newest first. Never replace a missing or doubtful litter with an older one.
    function recentTotal(history, litters, n) {
        if (litters.length < n) return null;
        let sum = 0;
        for (let i = 0; i < n; i++) {
            const r = history[i], parity = count(r.parity);
            if (r !== litters[i] || parity === null) return null;
            if (i && (count(history[i-1].parity) !== parity + 1 ||
                (history[i-1].full && r.full && history[i-1].full <= r.full))) return null;
            sum += r.litter;
        }
        if (history[n] && count(history[n].parity) === count(history[n-1].parity)) return null;
        return sum;
    }
    function matingInfo(sow, r, today) {
        // Same legacy dates as trace-month.js. Only infer a year for a recorded month/day.
        const farrow = r.full || date('2026-' + String(r.date).trim().replace(/[./]/g,'-'));
        const raw = String(r.matingDate ?? '').trim();
        const short = raw.match(/^(\d{1,2})[./-](\d{1,2})$/);
        let day = date(raw);
        const anchor = date(r.expDate) || farrow;
        if (!day && anchor) {
            const near = d => d && Math.abs(Date.parse(anchor) - Date.parse(d) - 115 * DAY) <= 35 * DAY;
            if (short) {
                const year = Number(anchor.slice(0,4));
                day = [year - 1, year].map(y => date(`${y}-${short[1]}-${short[2]}`)).find(near);
            } else if (!raw && count(r.parity) !== null && count(sow.parity) === count(r.parity)) {
                const current = date(sow.matingDate);
                if (near(current)) day = current;
            }
        }
        if (!day || day > today || (farrow && day >= farrow)) {
            return {label:short ? raw + ' (연도 확인)' : raw ? '날짜 확인' : '미기록'};
        }
        const daysSinceMonday = (new Date(day).getUTCDay() + 6) % 7;
        const monday = shift(day, -daysSinceMonday);
        return {label:day, inferred:!!short, monday};
    }
    function validLitters(history, includeZero) {
        const seen = new Set();
        return history.filter(r => {
            if (r.litter === null || (!includeZero && !r.litter)) return false;
            const parity = count(r.parity);
            if (seen.has(r.day) || (parity !== null && seen.has(parity))) return false;
            seen.add(r.day);
            if (parity !== null) seen.add(parity);
            return true;
        });
    }
    function compareWeek(r, weeks) {
        const {label, inferred, monday} = r.mating;
        const week = weeks.get(monday);
        const info = {parity:r.parity, litter:r.litter, matingDate:label, inferred, monday};
        if (!week) return info;
        const peers = week.size - 1;
        const peerMean = peers ? (week.sum - r.litter) / peers : null;
        return {...info, peers, peerMean, difference:peers ? r.litter - peerMean : null,
            total:week.size, low:week.low, lowPercent:100 * week.low / week.size};
    }
    function farrowings(sow, today) {
        return (Array.isArray(sow.history) ? sow.history : []).filter(Boolean).map(record)
            .filter(r => r.day && (!r.full || r.full <= today))
            .sort((a,b) => Number(b.parity || 0)-Number(a.parity || 0) || b.day.localeCompare(a.day));
    }
    function isRegistered(sow) {
        return sow.isActive !== false && !['도태','폐사','매각','출하'].includes(sow.currentStatus) &&
            (Number(sow.parity) >= 1 || (Number(sow.parity) === 0 && sow.currentStatus === '임신'));
    }
    function cullAssessment(sow, today) {
        if (!sow?.sowNo || !isRegistered(sow)) return null;
        const history = farrowings(sow, today);
        const litters = validLitters(history, false);
        const triple = recentTotal(history, litters, 3);
        if (triple !== null && triple <= THREE_LITTER_MAX) return {count:3, total:triple};
        const pair = recentTotal(history, litters, 2);
        return pair !== null && pair < CULL_LIMIT ? {count:2, total:pair} : null;
    }
    function analyze(sows, mode, today, includeZero = false) {
        const rows = [], unknown = [], recommendations = [];
        const weeks = new Map();
        for (const sow of sows) {
            if (!sow || !sow.sowNo) continue;
            const history = farrowings(sow, today);
            // Historical cohorts include sows since removed, at most once per mating week.
            const litters = validLitters(history, includeZero);
            const counted = new Set();
            for (const r of litters) {
                r.mating = matingInfo(sow, r, today);
                const key = r.mating.monday;
                if (!key) continue;
                if (counted.has(key)) {
                    r.mating = {label:'종부일 중복'};
                    continue;
                }
                counted.add(key);
                const week = weeks.get(key) || {size:0, sum:0, low:0};
                week.size++;
                week.sum += r.litter;
                if (r.litter <= LOW_MAX) week.low++;
                weeks.set(key, week);
            }
            if (!isRegistered(sow)) continue;
            const chosen = mode === 'all' ? history : history.slice(0, mode === 'three' ? 3 : 1);
            const reason = !chosen.length ? '분만 기록 없음' : mode === 'three' && chosen.length < 3 ? '최근 3회 기록 부족' : chosen.some(r => r.conflict) ? '앱 간 산자수 불일치' : chosen.some(r => r.litter === null) ? '산자수 미입력' : !includeZero && chosen.some(r => r.litter === 0) ? '0두 기록 확인 필요' : '';
            const pairTotal = recentTotal(history, litters, 2);
            const recommended = pairTotal !== null && pairTotal < CULL_LIMIT;
            const row = {sow, history, chosen, reason, pairTotal, recommended, value:reason ? null : chosen.reduce((sum,r) => sum+r.litter,0)/chosen.length};
            if (recommended) {
                row.lifetimeCount = litters.length;
                row.lifetimeMean = litters.reduce((sum,r) => sum+r.litter,0) / litters.length;
                recommendations.push(row);
            }
            (reason ? unknown : rows).push(row);
        }
        for (const row of recommendations) {
            row.comparisons = row.history.slice(0,2).reverse().map(r => compareWeek(r, weeks));
        }
        rows.sort((a,b) => a.value-b.value || String(a.sow.sowNo).localeCompare(String(b.sow.sowNo), 'ko', {numeric:true}));
        recommendations.sort((a,b) => a.pairTotal-b.pairTotal || String(a.sow.sowNo).localeCompare(String(b.sow.sowNo), 'ko', {numeric:true}));
        return {rows, unknown, recommendations};
    }
    const api = {analyze, cullAssessment, CULL_LIMIT, THREE_LITTER_MAX, LOW_MAX};
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.SowProductivity = api;
})(typeof window === 'object' ? window : globalThis);
