(function (root) {
    'use strict';
    const farm = 'https://firestore.googleapis.com/v1/projects/sungamfarm/databases/(default)/documents/farms/sungamfarm';
    const fields = {
        stocks: 'manualReplacement boar avgPiglets',
        grower: 'id pigs penDetails penDates weaningDate date pendingShipments',
        weaning: 'id pigs penDetails penDates weaningDate date pendingShipments',
        sows: 'parity currentStatus isActive matingDate history',
        weaning_records: 'sowCount totalWeaned',
        shipments: 'date count isExpected',
        feed_orders: 'bulkBin quantity bagWeightKg deliveryDate receivingDate date isShared unit'
    };

    function unpack(v) {
        if (v.mapValue) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k,x]) => [k,unpack(x)]));
        if (v.arrayValue) return (v.arrayValue.values || []).map(unpack);
        if ('integerValue' in v) return Number(v.integerValue);
        return v.stringValue ?? v.doubleValue ?? v.booleanValue ?? v.timestampValue ?? null;
    }

    // Weaning dates are document IDs. Older entries may use a dot or a
    // single-digit month. Only narrow whole-month requests from the comparison UI.
    function weaningFilter(range) {
        const monthStart = /^\d{4}-(0[1-9]|1[0-2])-01$/;
        if (!monthStart.test(range.from) || !monthStart.test(range.until)) return null;
        const base = farm.split('/v1/')[1] + '/weaning_records/';
        const filters = [];
        for (let date = new Date(range.from); date.toISOString().slice(0,10) < range.until; date.setUTCMonth(date.getUTCMonth()+1)) {
            const year = date.getUTCFullYear(), month = String(date.getUTCMonth()+1);
            for (const m of new Set([month,month.padStart(2,'0')])) for (const sep of ['-','.']) {
                const prefix = year + sep + m + sep;
                const bound = (op,suffix) => ({fieldFilter:{field:{fieldPath:'__name__'},op,
                    value:{referenceValue:base + prefix + suffix}}});
                filters.push({compositeFilter:{op:'AND',filters:[
                    bound('GREATER_THAN_OR_EQUAL','0'),bound('LESS_THAN',':')
                ]}});
            }
            if (filters.length > 30) return null;
        }
        return filters.length ? {compositeFilter:{op:'OR',filters}} : null;
    }

    async function readCollection(name, readTime, range, field, request) {
        const structuredQuery = {
            from: [{collectionId: name}],
            select: {fields: fields[name].split(' ').map(fieldPath => ({fieldPath}))}
        };
        if (range && name === 'weaning_records') {
            const where = weaningFilter(range);
            if (where) structuredQuery.where = where;
        } else if (range && field) {
            const bound = (op,stringValue) => ({fieldFilter:{field:{fieldPath:field},op,value:{stringValue}}});
            structuredQuery.where = {compositeFilter:{op:'AND', filters:[
                bound('GREATER_THAN_OR_EQUAL',range.from),bound('LESS_THAN',range.until)
            ]}};
        }
        const response = await request(farm + ':runQuery', {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({structuredQuery, readTime}), signal: AbortSignal.timeout(15000)
        });
        if (response.status === 400 && name === 'weaning_records' && structuredQuery.where) {
            return readCollection(name, readTime, null, null, request);
        }
        if (!response.ok) throw new Error(name + ' ' + response.status);
        const results = await response.json();
        if (!Array.isArray(results) || results.some(r => r.error)) throw new Error(name);
        return results.filter(r => r.document).map(({document}) => ({
            ...unpack({mapValue:document}), key: document.name.split('/').pop()
        }));
    }

    async function load(readTime, range, request = root.FarmSession?.request) {
        const sets = await Promise.all(Object.keys(fields).map(async name => {
            if (range && name === 'feed_orders') {
                const pages = await Promise.all(['date','deliveryDate','receivingDate'].map(f => readCollection(name, readTime, range, f, request)));
                return [name, [...new Map(pages.flat().map(row => [row.key,row])).values()]];
            }
            return [name, await readCollection(name, readTime, range, name === 'shipments' ? 'date' : null, request)];
        }));
        const data = Object.fromEntries(sets);
        data.stocks = data.stocks.find(item => item.key === 'current');
        const complete = (batches, size) => Array.from({length:size}, (_,i) => 'batch_'+(i+1))
            .every(key => batches.some(b => b.key === key));
        if (!data.stocks || !data.sows.length || !complete(data.grower,8) || !complete(data.weaning,5)) {
            throw new Error('Incomplete inventory');
        }
        return data;
    }
    async function documentAt(path) {
        const response = await root.FarmSession.request(farm+'/'+path,{cache:'no-store',signal:AbortSignal.timeout(15000)});
        if (response.status === 404) return null;
        if (!response.ok) throw new Error('Read '+response.status);
        return unpack({mapValue:await response.json()});
    }
    async function archived(month) {
        const doc = await documentAt('trace_months/'+month);
        if (!doc) return null;
        const report = JSON.parse(doc.report);
        if (!report || report.month !== month || !report.stats || !report.stock || !Array.isArray(report.notes)) throw new Error('Invalid report');
        return report;
    }
    async function saveRecovered(report) {
        if (!report.recovered || !report.stock || !Number.isFinite(report.stock.total)) throw new Error('Missing history');
        // Create only. An existing month-end snapshot always wins.
        const response = await root.FarmSession.request(farm+'/trace_months?documentId='+report.month,{
            method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({fields:{report:{stringValue:JSON.stringify(report)},recoveredAt:{timestampValue:new Date().toISOString()}}})
        });
        if (!response.ok && response.status !== 409) throw new Error('Save '+response.status);
        return archived(report.month);
    }
    const api = {farm, load, archived, history:day=>documentAt('history/'+day), saveRecovered};
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.TraceSource = api;
})(globalThis);
