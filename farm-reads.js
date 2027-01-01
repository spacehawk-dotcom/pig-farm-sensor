// A group is usable only after every query has returned a server snapshot.
// Keep a group active after first use unless its owner or date range changes.
(function (root) {
    'use strict';
    function watch(queries, publish, fail) {
        const snapshots = new Map(), stops = [];
        let active = true;
        function stop() {
            active = false;
            stops.splice(0).forEach(unsubscribe => unsubscribe());
        }
        function error(e) {
            if (!active) return;
            stop();
            fail(e);
        }
        try {
            queries.forEach((query, i) => {
                stops.push(query.onSnapshot({includeMetadataChanges:true}, snapshot => {
                    if (!active || (snapshot.metadata.fromCache && !snapshots.has(i))) return;
                    snapshots.set(i, snapshot);
                    if (snapshots.size === queries.length) publish(queries.map((_, n) => snapshots.get(n)));
                }, error));
            });
        } catch (e) { error(e); }
        return stop;
    }

    const empty = [];
    // key identifies all query parameters. Pass null to release the group.
    function useLive(user, key, requested, queries) {
        const {useState, useEffect, createElement} = root.React;
        const [state, setState] = useState(null);
        const [retry, setRetry] = useState(0);
        const current = user && state?.user === user && state.key === key ? state : null;
        const enabled = !!user && key != null && (requested || !!current);
        useEffect(() => {
            if (!enabled) { setState(null); return; }
            setState({user, key});
            return watch(queries(), snapshots => setState({user, key, snapshots}), error => {
                console.error('Firebase 조회 실패', error);
                setState({user, key, error});
            });
        }, [user, key, enabled, retry]);
        const ready = !!current?.snapshots;
        const notice = ready ? null : createElement('div', {role:'status', className:'p-3 text-sm font-bold'},
            current?.error ? createElement('button', {type:'button', onClick:() => setRetry(n => n + 1)},
                '자료를 불러오지 못했습니다. 다시 시도') : '자료를 불러오는 중입니다.');
        return {ready, notice, snapshots:current?.snapshots || empty};
    }

    function localDay(date) {
        return [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
    }
    function range(ref, field, start, end) {
        return ref.where(field, '>=', start).where(field, '<', end);
    }
    function calendar(ref, year, month) {
        const start = localDay(new Date(year, month, 1)), end = localDay(new Date(year, month+1, 1));
        return ['date','deliveryDate'].map(field => range(ref, field, start, end));
    }
    function orders(snapshots) {
        const unique = new Map();
        for (const snapshot of snapshots) for (const doc of snapshot.docs) {
            const data = root.FeedWeights.normalizeOrder(doc.data());
            if (data && typeof data.date === 'string') unique.set(doc.id, {id:doc.id, ...data});
        }
        return Array.from(unique.values()).sort((a,b) => b.date.localeCompare(a.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
    root.FarmReads = {watch, useLive, localDay, range, calendar, orders};
})(globalThis);
