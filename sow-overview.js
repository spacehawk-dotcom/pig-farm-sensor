// Disposable dashboard data. Only the original sow documents are used for editing.
(function (root) {
    const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const overview = collection => collection.parent.collection('settings').doc('sowOverviewV1');
    function project(data) {
        const row = {};
        for (const key of ['sowNo', 'parity', 'currentStatus', 'matingDate', 'farrowingDate']) {
            if (Object.hasOwn(data, key)) row[key] = data[key];
        }
        if (Array.isArray(data.history)) {
            // The feeder matches by parity, including duplicates and expected dates.
            // Keep all matching candidates even when the current parity changes separately.
            const history = data.history.filter(Boolean).sort((a,b) => b.parity - a.parity);
            const dates = h => ({parity:h.parity ?? null, date:h.date ?? null, expDate:h.expDate ?? null});
            row.history = history.slice(0,3).map(h => ({...dates(h),
                total:h.total ?? h.totalBorn ?? null, born:h.born ?? null}));
            row.olderDates = history.slice(3).map(dates);
        }
        return row;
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
            if (current.schema === 2 && current.day === day && current.rows && Object.keys(current.rows).length) {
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
                    tx.set(ref, {schema:2, day, rows, revision:(live.revision || 0) + 1});
                });
            } catch { fallback(); }
        }, fallback);
        return stop;
    }
    root.SowOverview = {
        project, watch,
        add: (collection, data) => write(collection.doc(), 'set', data),
        update: (ref, data) => write(ref, 'update', data),
        remove: ref => write(ref, 'delete')
    };
})(typeof window === 'undefined' ? globalThis : window);
