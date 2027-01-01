// Disposable dashboard data. Only the original sow documents are used for editing.
(function (root) {
    const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const overview = collection => collection.parent.collection('settings').doc('sowOverviewV1');

    // The current month and the previous eleven calendar months. The year
    // picker can also preview a calendar year without changing the divisor.
    function monthlyAverage(counts, through, year = null) {
        const [y,m] = through.split('-').map(Number);
        const from = year == null ? new Date(Date.UTC(y,m-1-11,1)).toISOString().slice(0,7) : year + '-01';
        const to = year == null || year >= y ? through : year + '-12';
        let sum = 0, months = 0;
        for (const [key,raw] of Object.entries(counts || {})) {
            if (key < from || key > to || !/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) continue;
            const count = typeof raw === 'string' ? Number(raw) : raw;
            if (!Number.isSafeInteger(count) || count <= 0) continue;
            sum += count;
            months++;
        }
        return {from, to, months, average:months ? Math.round(sum / months) : null};
    }
    function project(data) {
        const row = {};
        for (const key of ['id', 'sowNo', 'parity', 'currentStatus', 'isActive', 'matingDate', 'farrowingDate']) {
            if (Object.hasOwn(data, key)) row[key] = data[key];
        }
        if (Object.hasOwn(data,'history')) {
            // Keep both totals: conflicting or missing counts affect cull recommendations.
            const records = Array.isArray(data.history) ? data.history : [];
            const history = records.filter(Boolean).map((record,index) => {
                const result = {index};
                for (const key of ['parity','date','expDate','matingDate','total','totalBorn','born']) {
                    if (Object.hasOwn(record,key)) result[key] = record[key];
                }
                return result;
            }).sort((a,b) => b.parity - a.parity);
            row.history = history.slice(0,3);
            row.olderDates = history.slice(3);
        }
        return row;
    }

    function forReport({dbId, history = [], olderDates = [], ...row}) {
        return {id:dbId, ...row, history:[...history,...olderDates]
            .sort((a,b) => a.index - b.index).map(({index,...record}) => record)};
    }

    // Keep changes atomic, including deletes. Merge only the fields actually
    // changed so a simultaneous edit of another field is not rolled back.
    async function write(ref, action, data) {
        const batch = ref.firestore.batch();
        if (action === 'delete') batch.delete(ref);
        else batch[action](ref, data);
        const values = root.firebase.firestore.FieldValue;
        const row = action === 'delete' ? values.delete() : project(data);
        batch.set(overview(ref.parent), {
            revision: values.increment(1), rows: { [ref.id]: row }
        }, {merge:true});
        await batch.commit();
        return ref;
    }

    function watch(collection, display, useOriginals, {readOnly = false} = {}) {
        const ref = overview(collection);
        let stopped = false;
        const stop = () => { stopped = true; unsubscribe(); };
        const fallback = () => {
            if (stopped) return;
            stop();
            useOriginals();
        };
        const unsubscribe = ref.onSnapshot({includeMetadataChanges:true}, async snap => {
            if (stopped || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
            const current = snap.data() || {};
            const day = today();
            // Older dashboard tabs also watch this document and rebuild any
            // unknown schema. Keep the compatible layout and mark the extra fields.
            if (current.schema === 2 && current.reportSchema === 1 && current.day === day &&
                current.rows && Object.keys(current.rows).length && Object.values(current.rows).every(row =>
                    (row.history || []).every(h => Number.isInteger(h.index)))) {
                display(Object.entries(current.rows).map(([dbId, row]) => ({...row, dbId})));
                return;
            }
            if (readOnly) return fallback();
            // First open each day also reconciles changes from older app versions.
            // Never seed from a cached query, or publish across a concurrent edit.
            try {
                const all = await collection.get({source:'server'});
                if (stopped) return;
                if (all.empty || all.metadata.hasPendingWrites) return fallback();
                const rows = Object.fromEntries(all.docs.map(doc => [doc.id, project(doc.data())]));
                await ref.firestore.runTransaction(async tx => {
                    const live = (await tx.get(ref)).data() || {};
                    if (live.revision !== current.revision || stopped) return;
                    tx.set(ref, {schema:2, reportSchema:1, day, rows, revision:(live.revision || 0) + 1});
                });
            } catch { fallback(); }
        }, fallback);
        return stop;
    }
    root.SowOverview = {
        project, watch, forReport, monthlyAverage,
        add: (collection, data) => write(collection.doc(), 'set', data),
        update: (ref, data) => write(ref, 'update', data),
        remove: ref => write(ref, 'delete')
    };
})(typeof window === 'undefined' ? globalThis : window);
