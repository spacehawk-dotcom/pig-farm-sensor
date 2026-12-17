(function (root) {
    'use strict';
    const commonJS = typeof module === 'object' && module.exports;
    const weights = commonJS ? require('./feed-weights.js') : root.FeedWeights;
    const DAY = 86400000;
    const today = (now = Date.now()) => new Date(+now + 9 * 3600000).toISOString().slice(0,10);
    const shift = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0,10);
    function lastDay(month) {
        const [year, m] = month.split('-').map(Number);
        return new Date(Date.UTC(year,m,0)).toISOString().slice(0,10);
    }
    function full(value) {
        const match = String(value || '').trim().match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:[ T].*)?$/);
        if (!match) return '';
        const day = match[1]+'-'+match[2].padStart(2,'0')+'-'+match[3].padStart(2,'0');
        return Number.isFinite(Date.parse(day)) && shift(day,0) === day ? day : '';
    }
    // 연도 없는 생산기록은 같은 산차의 종부일·예정일과 가까운 날짜로만 복원한다.
    function near(raw, anchor, tolerance) {
        const md = String(raw || '').trim().match(/^(\d{1,2})[./-](\d{1,2})$/);
        if (!md || !anchor) return '';
        const year = Number(anchor.slice(0,4));
        return [year-1,year,year+1].map(y => full(y+'-'+md[1]+'-'+md[2]))
            .find(d => d && Math.abs(Date.parse(d)-Date.parse(anchor)) <= tolerance * DAY) || '';
    }
    function count(v) {
        return v != null && String(v).trim() && Number.isSafeInteger(+v) && +v >= 0 ? +v : null;
    }
    function inventory(data, asOf, notes) {
        let sows = 0, gilts = 0, nursing = 0;
        for (const sow of data.sows) {
            if (sow.isActive === false || ['폐사','도태','출하','매각'].includes(sow.currentStatus)) continue;
            const status = String(sow.currentStatus || '').trim().toLowerCase();
            if (+sow.parity > 0 || ['임신','pregnancy','pregnant'].includes(status)) sows++;
            else gilts++;
            if (['포유','nursing','mammal','suckling','lactation'].includes(status)) nursing++;
        }
        const replacement = count(data.stocks.manualReplacement) ?? gilts;
        const nursingPigs = Math.floor(nursing * (Number(data.stocks.avgPiglets) || 10));
        const stock = {sows, gilts:replacement, boars:count(data.stocks.boar) ?? 0,
            piglets:nursingPigs, growers:0, finishers:0, unknown:0, nursingPigs, replacement, giltBarn:0};
        for (const b of [...data.weaning,...data.grower]) {
            const pens = (b.penDetails || []).map(n => count(n) ?? 0);
            const sum = pens.reduce((a,n) => a+n,0);
            const pigs = count(b.pigs) ?? sum;
            if (b.pendingShipments?.some(p => p.date && p.date <= asOf)) notes.add('처리 대기 중인 출하가 있습니다. 재고와 출하 기록을 확인하세요.');
            if (data.grower.includes(b) && (b.key === 'batch_8' || Number(b.id) === 8)) {
                stock.giltBarn += pigs;
                stock.gilts += pigs;
                continue;
            }
            if (sum && sum !== pigs) {
                notes.add('돈방과 배치 두수가 달라 해당 배치를 일령 미확인으로 표시했습니다.');
                stock.unknown += pigs;
                continue;
            }
            (sum ? pens : [pigs]).forEach((n,i) => {
                if (!n) return;
                const day = full((sum && b.penDates?.[i]) || b.weaningDate || b.date);
                if (!day || day > asOf) { stock.unknown += n; return; }
                const age = 20 + (Date.parse(asOf) - Date.parse(day)) / DAY;
                stock[age <= 60 ? 'piglets' : age <= 120 ? 'growers' : 'finishers'] += n;
            });
        }
        if (stock.unknown) notes.add('일령 미확인 두수도 총 사육두수에는 포함됩니다.');
        stock.total = stock.sows + stock.gilts + stock.boars + stock.piglets + stock.growers + stock.finishers + stock.unknown;
        return stock;
    }

    function summarize(data, asOf, includeStock = true) {
        if (!full(asOf) || full(asOf) !== asOf) throw new Error('Invalid date');
        const month = asOf.slice(0,7), notes = new Set();
        const inMonth = day => day && day.startsWith(month+'-') && day <= asOf;
        const stock = includeStock ? inventory(data,asOf,notes) : null;
        const stats = {matings:0, farrowings:0, weaningLitters:0, born:0, nursing:0, weaned:0, shipped:0, feedKg:0};
        let unclear = 0, duplicates = 0;
        for (const sow of data.sows) {
            const current = full(sow.matingDate);
            const matings = new Set([current]), farrowings = new Set(), cycles = new Set();
            const rows = (sow.history || []).filter(Boolean).sort((a,b) => +b.parity - +a.parity);
            for (const [i,r] of rows.entries()) {
                // 농장에서 확인한 기존 월/일 형식의 분만 기록은 모두 2026년이다.
                const rawDate = String(r.date || '').trim();
                const farrow = full(rawDate) || (/^\d{1,2}[./-]\d{1,2}$/.test(rawDate) ? full('2026/'+rawDate) : '');
                const expected = full(r.expDate);
                const anchor = expected || farrow;
                const mating = full(r.matingDate) || near(r.matingDate, anchor && shift(anchor,-115),35)
                    || (i === 0 && current && (!r.matingDate && +sow.parity === +r.parity || near(r.matingDate,current,0)) ? current : '');
                if (mating) matings.add(mating);
                if (!farrow && rawDate) unclear++;
                if (!inMonth(farrow)) continue;
                const litter = count(r.total) ?? count(r.totalBorn), suckling = count(r.born);
                // 같은 모돈의 같은 달에 분만일만 다르게 중복 입력된 동일 산차도 한 복으로 집계한다.
                const cycle = full(r.matingDate) && count(r.parity) !== null && litter !== null && suckling !== null
                    ? [full(r.matingDate), Number(r.parity), litter, suckling].join('|') : null;
                if (farrowings.has(farrow) || (cycle && cycles.has(cycle))) {
                    duplicates++;
                    continue;
                }
                farrowings.add(farrow);
                if (cycle) cycles.add(cycle);
                if (litter === null || suckling === null) notes.add('분만 기록에 빠진 산자수 또는 포유두수는 합계에서 제외했습니다.');
                stats.born += litter ?? 0;
                stats.nursing += suckling ?? 0;
            }
            stats.matings += [...matings].filter(inMonth).length;
            stats.farrowings += farrowings.size;
        }
        if (duplicates) notes.add('같은 모돈의 중복 분만 기록 '+duplicates+'건은 집계에서 제외했습니다.');
        if (unclear) notes.add('전체 생산 기록에서 날짜가 잘못된 분만 기록 '+unclear+'건은 제외했습니다.');
        for (const r of data.weaning_records) {
            if (!inMonth(full(r.key))) continue;
            stats.weaningLitters += count(r.sowCount) ?? 0;
            stats.weaned += count(r.totalWeaned) ?? 0;
        }
        for (const r of data.shipments) {
            if (!r.isExpected && inMonth(full(r.date))) stats.shipped += count(r.count) ?? 0;
        }
        for (const order of data.feed_orders) {
            if (order.isShared === false || !inMonth(full(order.deliveryDate || order.receivingDate || order.date))) continue;
            const {quantity,unit} = weights.normalizeOrder(order);
            if (!Number.isFinite(+quantity)) { notes.add('중량을 확인할 수 없는 사료 주문이 있습니다.'); continue; }
            stats.feedKg += Math.round(+quantity * (/^kg$/i.test(unit) ? 1 : 1000));
        }
        return {month, asOf, stock, stats, notes:[...notes]};
    }
    function recover(data, month, history) {
        const report = summarize(data,lastDay(month),false);
        const s = history?.stocks;
        if (!s) return report;
        const [sows,replacement,giltBarn,boars,piglet,grower] =
            [s.sow,s.replacement,s.gilt_batch,s.boar,s.piglet,s.grower].map(count);
        if ([sows,replacement,giltBarn,boars,piglet,grower].includes(null)) return report;
        // 이전 일일 기록은 돈사 기준 합계만 남아 있어 일령 구간으로 역산하지 않는다.
        report.stock = {sows, replacement, giltBarn, gilts:replacement+giltBarn, boars,
            legacyPiglet:piglet, legacyGrower:grower, nursingPigs:count(s.nursingPiglets),
            total:sows+replacement+giltBarn+boars+piglet+grower};
        report.recovered = true;
        report.historyUpdatedAt = history.updatedAt || null;
        return report;
    }
    const api = {today, lastDay, shift, summarize, recover};
    if (commonJS) module.exports = api;
    else root.TraceMonth = api;
})(globalThis);
