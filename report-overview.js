// Read model for the report. Source writes and the corresponding changed rows
// share a Firestore batch/transaction. No original record is edited from a projection.
(function (root) {
    'use strict';
    const fields = {
        shipments: ['date','count','isExpected'],
        shipment_summaries: ['avgWeight'],
        feed_orders: ['date','deliveryDate','receivingDate','feedType','type','feedName','bulkBin',
            'quantity','amount','weight','kg','unit','bagWeightKg','isMock']
    };
    const cache = collection => collection.parent.collection('settings').doc('reportV1_' + collection.id);
    const project = (kind, data) => Object.fromEntries(fields[kind]
        .filter(key => Object.hasOwn(data,key)).map(key => [key,data[key]]));
    const dateOf = (kind, id, row) => kind === 'shipment_summaries' ? id :
        kind === 'feed_orders' ? row.deliveryDate || row.receivingDate || row.date : row.date;

    function validDay(value, today) {
        const day = typeof value === 'string' && value.slice(0,10);
        if (!day || day > today || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
        const time = Date.parse(day);
        return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === day ? day : null;
    }

    function shippedHeads(record, today) {
        const heads = Number(record.count);
        return !record.isExpected && validDay(record.date,today) && Number.isSafeInteger(heads) && heads > 0 ? heads : 0;
    }

    // The rolling snapshot already contains orders received on/after the cutoff.
    // Earlier orders may match more than one of the three legacy date fields.
    function previousOrders(snapshots, since) {
        const rows = new Map();
        for (const snap of snapshots) for (const doc of snap.docs) {
            const row = doc.data();
            if (dateOf('feed_orders',doc.id,row) < since) rows.set(doc.id,row);
        }
        return [...rows.values()];
    }

    // Imported monthly totals replace the individual orders for those months.
    function withImportedFeed(orders, imported) {
        const months = new Set(imported.map(r => r.date.slice(0,7)));
        return [...orders.filter(r => !months.has(String(dateOf('feed_orders',null,r)).slice(0,7))), ...imported];
    }

    function feedKg(order) {
        const qty = Number(order.quantity) || Number(order.amount) || Number(order.weight);
        const kg = qty ? qty * (/^kg$/i.test(order.unit) ? 1 : 1000) : Number(order.kg);
        return Number.isFinite(kg) && kg > 0 ? kg : 0;
    }

    function weaningByYear(records, today) {
        const years = new Map();
        for (const record of records) {
            const day = validDay(record.date,today);
            const litters = Number(record.sowCount), heads = Number(record.totalWeaned);
            if (!day || !Number.isSafeInteger(litters) || litters <= 0 ||
                record.totalWeaned == null || record.totalWeaned === '' || !Number.isSafeInteger(heads) || heads < 0) continue;
            const year = day.slice(0,4);
            const row = years.get(year) || {year, litters:0, heads:0};
            row.litters += litters;
            row.heads += heads;
            years.set(year,row);
        }
        return [...years.values()].sort((a,b) => b.year - a.year)
            .map(row => ({...row, average:(row.heads / row.litters).toFixed(1)}));
    }

    const emptyFcr = () => ({shipped:0, liveKg:0, estimatedHeads:0, feedKg:0});
    const ratio = ({feedKg, liveKg}) => feedKg && liveKg ? (feedKg / liveKg).toFixed(2) : null;

    // Sum the weights before dividing, including when a period spans two years.
    function accumulateFcr({since = '', today, shipments = [], weights = {}, orders = []}, rowFor) {
        for (const record of shipments) {
            const heads = shippedHeads(record,today);
            if (!heads || record.date < since) continue;
            const row = rowFor(record.date);
            const weight = Number(weights[record.date.slice(0,10)]?.avgWeight);
            const measured = Number.isFinite(weight) && weight > 0;
            row.shipped += heads;
            row.liveKg += heads * (measured ? weight : 115);
            if (!measured) row.estimatedHeads += heads;
        }
        for (const order of orders) {
            const day = validDay(dateOf('feed_orders',null,order),today);
            if (!day || day < since) continue;
            const kg = feedKg(order);
            if (kg) rowFor(day).feedKg += kg;
        }
    }

    function periodFcr(period) {
        const totals = emptyFcr();
        accumulateFcr(period, () => totals);
        return {...totals, fcr:ratio(totals)};
    }

    // Calendar years use actual shipments. Keep the rolling MSY estimate separate.
    function calendarStats({today, shipments = [], weights = {}, orders = [], weaning = {}, monthlySows = {}, currentSows = 0}) {
        const years = new Map(), current = today.slice(0,4);
        function rowFor(day) {
            const year = day.slice(0,4);
            if (!years.has(year)) years.set(year, {year, months:0, sowSum:0, weaned:0, weanRecords:0,
                ...emptyFcr()});
            return years.get(year);
        }
        rowFor(today);
        for (const [month,value] of Object.entries(monthlySows)) {
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0,7) ||
                !Number.isFinite(+value) || +value <= 0) continue;
            const row = rowFor(month);
            row.months++;
            row.sowSum += +value;
        }
        for (const [date,record] of Object.entries(weaning)) {
            const count = record?.totalWeaned;
            if (!validDay(date,today) || count == null || count === '' || !Number.isSafeInteger(+count) || +count < 0) continue;
            const row = rowFor(date);
            row.weaned += +count;
            row.weanRecords++;
        }
        accumulateFcr({today, shipments, weights, orders}, rowFor);
        for (const row of years.values()) {
            row.avgSows = row.months ? Math.round(row.sowSum / row.months) : row.year === current ? currentSows : 0;
            row.psy = row.avgSows && row.weanRecords ? (row.weaned / row.avgSows).toFixed(1) : null;
            row.msy = row.avgSows && (row.shipped || row.year === current) ? (row.shipped / row.avgSows).toFixed(1) : null;
            row.fcr = ratio(row);
        }
        return [...years.values()].sort((a,b) => Number(b.year) - Number(a.year));
    }

    // Multiple orders or scheduled shipments can commit together.
    function writer(batch, collection) {
        const changes = new Map();
        function set(ref, data, options) {
            if (options) batch.set(ref,data,options);
            else batch.set(ref,data);
            changes.set(ref.id, project(collection.id,data));
        }
        function update(ref, data) {
            batch.update(ref,data);
            changes.set(ref.id, project(collection.id,data));
        }
        function remove(ref) {
            batch.delete(ref);
            changes.set(ref.id, root.firebase.firestore.FieldValue.delete());
        }
        function flush() {
            if (!changes.size) return;
            batch.set(cache(collection), {
                revision:root.firebase.firestore.FieldValue.increment(1),
                rows:Object.fromEntries(changes)
            }, {merge:true});
            changes.clear();
        }
        async function commit() { flush(); await batch.commit(); }
        return {set,update,remove,flush,commit};
    }
    async function save(ref, action, data, options) {
        const w = writer(ref.firestore.batch(),ref.parent);
        w[action](ref,data,options);
        await w.commit();
    }

    function snapshot(kind, rows, since) {
        // Match Firestore's original ordering, including equal-day entries.
        const entries = Object.entries(rows).filter(([id,row]) => dateOf(kind,id,row) >= since);
        const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
        entries.sort(([a,x],[b,y]) => (kind === 'shipments' ? cmp(x.date,y.date) : 0) || cmp(a,b));
        return {metadata:{fromCache:false},docs:entries.map(([id,row]) => ({id,data:()=>row}))};
    }

    function annual(collection, since) {
        const kind = collection.id;
        // Reuse the same snapshot throughout the month, but apply the exact
        // rolling-year cutoff each time it is read.
        const start = since.slice(0,7) + '-01';
        const source = from => kind === 'feed_orders' ? collection : collection.where(
            kind === 'shipments' ? 'date' : root.firebase.firestore.FieldPath.documentId(), '>=', from);
        const ref = cache(collection);
        return {onSnapshot(options, publish, fail) {
            let closed = false, generation = 0, raw;
            function fallback() {
                if (closed || raw) return;
                stop();
                raw = source(since).onSnapshot(options,publish,fail);
            }
            const stop = ref.onSnapshot({includeMetadataChanges:true}, async snap => {
                if (closed || raw || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
                const ticket = ++generation;
                const active = () => !closed && !raw && generation === ticket;
                const current = snap.data() || {};
                if (current.since === start && current.rows && typeof current.rows === 'object') {
                    publish(snapshot(kind,current.rows,since));
                    return;
                }
                // Reconcile once per month. Only a complete server
                // result can seed the cache. Another writer invalidates this attempt.
                try {
                    const all = await source(start).get({source:'server'});
                    if (!active()) return;
                    if (all.metadata.hasPendingWrites) return fallback();
                    const rows = Object.fromEntries(all.docs.map(d => [d.id,project(kind,d.data())])
                        .filter(([id,row]) => dateOf(kind,id,row) >= start));
                    if (new TextEncoder().encode(JSON.stringify(rows)).length > 500000) return fallback();
                    await ref.firestore.runTransaction(async tx => {
                        const live = (await tx.get(ref)).data() || {};
                        if (!active() || live.revision !== current.revision) return;
                        tx.set(ref,{since:start,rows,revision:(live.revision || 0)+1});
                    });
                } catch { if (active()) fallback(); }
            },fallback);
            return () => { closed = true; stop(); raw?.(); };
        }};
    }
    root.ReportOverview = {annual,writer,save,calendarStats,periodFcr,previousOrders,withImportedFeed,feedKg,weaningByYear};
})(globalThis);
