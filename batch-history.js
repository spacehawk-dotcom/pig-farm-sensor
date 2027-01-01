(function (root) {
    'use strict';

    const conflict = '다른 변경이 있습니다. 창을 닫고 최신 기록을 확인하세요.';
    const collection = ref => ref.collection('batch_changes');
    const resetKind = kind => kind === 'reset' || kind === 'penReset';

    // Compare the original Firestore values, not the defaults added by the UI.
    function equal(a, b) {
        if (a === b) return true;
        if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
        if (typeof a.isEqual === 'function') return a.isEqual(b);
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length &&
            keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && equal(a[key], b[key]));
    }

    function create(db, accidents, actor, timestamp) {
        const originals = new WeakMap();
        function remember(view, snapshot) {
            originals.set(view, {path:snapshot.ref.path, data:snapshot.data()});
            return view;
        }
        function check(snapshot, view) {
            const original = originals.get(view);
            if (!snapshot.exists || !original || snapshot.ref.path !== original.path || !equal(snapshot.data(), original.data))
                throw Error(conflict);
            return snapshot.data();
        }

        // The revision also distinguishes two empty batches from different cycles.
        function write(tx, snap, patch, label, options = {}) {
            const before = snap.data();
            if (!before) throw Error(conflict);
            const {kind = 'edit', related = [], source = null, force = false} = options;
            const replacing = resetKind(kind) || kind === 'restore';
            const next = replacing ? patch : {...before, ...patch};
            if (!replacing && !force && equal(before, next)) return;
            const entry = collection(snap.ref).doc();
            const after = {...next, batchChangeId: entry.id};
            const record = {
                kind, label, actor: actor().slice(-6), at: timestamp(), source,
                from: before.pigs, to: after.pigs,
                changes: (before.penDetails || []).flatMap((count, i) =>
                    count === after.penDetails[i] && before.penDates?.[i] === after.penDates?.[i] ? [] :
                    [{pen: i + 1, from: count, to: after.penDetails[i],
                        oldDate: before.penDates?.[i] || '', newDate: after.penDates?.[i] || ''}])
            };
            if (resetKind(kind)) Object.assign(record, {before, after, related});
            else if (!replacing) {
                const keys = Object.keys(patch).filter(k => !equal(before[k], patch[k]));
                record.oldValues = Object.fromEntries(keys.map(k => [k, before[k] ?? null]));
                record.newValues = Object.fromEntries(keys.map(k => [k, patch[k]]));
            }
            if (kind === 'reset') record.transfers = options.transfers || [];
            tx.set(entry, record);
            if (replacing) tx.set(snap.ref, after);
            else tx.update(snap.ref, {...patch, batchChangeId: entry.id});
            return entry.id;
        }

        async function edit(ref, view, patch, label) {
            return db.runTransaction(async tx => {
                const snap = await tx.get(ref);
                check(snap, view);
                return write(tx, snap, patch, label);
            });
        }

        // Manual records, like stock transfers, must invalidate a concurrent reset.
        async function manualTransfer(ref, view, record) {
            const dest = ref.collection('transfer_records').doc();
            const next = await db.runTransaction(async tx => {
                const snap = await tx.get(ref);
                const before = check(snap, view);
                tx.set(dest, record);
                tx.update(ref, {transferRevision:dest.id});
                return {...before, transferRevision:dest.id};
            });
            originals.set(view, {path:ref.path, data:next});
        }

        async function reset(ref, view, stage, batchId, empty, pen) {
            if (!originals.has(view) || ref.id !== 'batch_' + batchId || ref.parent.id !== stage ||
                Number(view.id) !== Number(batchId)) throw Error(conflict);
            const single = pen != null;
            if (single && (!Number.isInteger(pen) || pen < 0 || pen >= view.penDetails.length))
                throw Error('칸 번호를 확인하세요.');
            // Web transactions can only read individual documents. Re-read all matched
            // rows inside the transaction. New accidents also change the parent revision.
            const [candidates, moves] = await Promise.all([
                accidents.where('batchId', 'in', [Number(batchId), String(batchId)]).get({source:'server'}),
                single ? {docs:[]} : ref.collection('transfer_records').get({source:'server'})
            ]);
            const matches = a => a && !a.archived && a.stage === stage && Number(a.batchId) === Number(batchId)
                && (!single || Number(a.penIndex) === pen);
            const rows = candidates.docs.filter(d => matches(d.data()));
            return db.runTransaction(async tx => {
                const snap = await tx.get(ref);
                const before = check(snap, view);
                let after = empty;
                if (single) {
                    after = {...before};
                    for (const k of ['penDetails','penDates','penIsResidual','penIsSick']) {
                        after[k] = [...view[k]];
                        after[k][pen] = empty[k][pen];
                    }
                    after.pigs = after.penDetails.reduce((a, n) => a + Number(n), 0);
                    after.pens = after.penDetails.filter(n => n > 0).length;
                    after.status = after.pigs ? 'active' : 'empty';
                }
                if (!moves.docs.length && !rows.length && !before.pigs && before.batchChangeId && !single &&
                    equal({...empty, batchChangeId:before.batchChangeId}, before))
                    throw Error('이미 초기화된 배치입니다. 변경 이력에서 복원할 수 있습니다.');
                if (!moves.docs.length && !rows.length && equal(before, after)) throw Error('초기화할 기록이 없습니다.');
                const transferDocs = await Promise.all(moves.docs.map(d => tx.get(d.ref)));
                const transfers = transferDocs.map(d => {
                    if (!d.exists) throw Error(conflict);
                    return {id:d.id, data:d.data()};
                });
                const snaps = await Promise.all(rows.map(d => tx.get(d.ref)));
                const related = snaps.map(d => {
                    if (!matches(d.data())) throw Error(conflict);
                    return {id:d.id, data:d.data()};
                });
                const id = write(tx, snap, after, single ? (pen + 1) + '칸 초기화' : '배치 초기화',
                    {kind: single ? 'penReset' : 'reset', related, transfers});
                for (const d of transferDocs) tx.delete(d.ref);
                for (const d of snaps) tx.update(d.ref, {archived:true, archivedByReset:id});
                return id;
            });
        }

        const restorable = (live, entry) => !!live && !!entry && resetKind(entry.kind) &&
            !entry.restoredBy && live.batchChangeId === entry.id && equal(live, entry.after);

        async function restore(ref, id) {
            const backup = collection(ref).doc(id);
            return db.runTransaction(async tx => {
                const [snap, event] = await Promise.all([tx.get(ref), tx.get(backup)]);
                const record = event.data();
                if (!event.exists || !restorable(snap.data(), {...record, id}) ||
                    ref.id !== 'batch_' + record.after.id ||
                    (record.before.id != null && ref.id !== 'batch_' + record.before.id)) throw Error(conflict);
                const related = record.related;
                const rows = await Promise.all(related.map(r => tx.get(accidents.doc(r.id))));
                rows.forEach((row, i) => {
                    if (!equal(row.data(), {...related[i].data, archived:true, archivedByReset:id}))
                        throw Error('폐사·도태 기록이 바뀌어 복원하지 않았습니다.');
                });
                const transfers = record.kind === 'reset' ? record.transfers || [] : [];
                const destinations = transfers.map(r => {
                    if (!r.id || r.id.includes('/')) throw Error(conflict);
                    return ref.collection('transfer_records').doc(r.id);
                });
                const existing = await Promise.all(destinations.map(dest => tx.get(dest)));
                if (existing.some(d => d.exists)) throw Error('돼지 이동 기록이 바뀌어 복원하지 않았습니다.');
                const revision = write(tx, snap, record.before, record.label + ' 취소 · 복원', {kind:'restore', source:id});
                destinations.forEach((dest, i) => tx.set(dest, transfers[i].data));
                rows.forEach((row, i) => tx.set(row.ref, related[i].data));
                tx.update(backup, {restoredBy:revision});
            });
        }
        return {write, check, remember, edit, manualTransfer, reset, restorable, restore};
    }

    const escape = value => String(value ?? '').replace(/[&<>"']/g,
        c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

    function renderEntry(entry, available, justReset) {
        const {before, changes, kind, actor} = entry;
        const when = entry.at?.toDate?.().toLocaleString('sv-SE', {timeZone:'Asia/Seoul'}) || '시각 미확인';
        const rows = (changes || []).map(c => `<p>${escape(c.pen)}칸 · ${escape(c.from)} → ${escape(c.to)}두${c.oldDate === c.newDate ? '' : ' · ' + escape(c.oldDate || '—') + ' → ' + escape(c.newDate || '—')}</p>`).join('');
        const notes = ['memo','growerInDate'].filter(k => k in (entry.newValues || {})).map(k =>
            `<p class="break-words">${k === 'memo' ? '메모' : '입식일'} · ${escape(entry.oldValues[k] || '—')} → ${escape(entry.newValues[k] || '—')}</p>`).join('');
        const preview = resetKind(kind) ? `
            <p>초기화 전 · ${escape(before.pens)}칸 · 폐사/도태 ${entry.related.length}건 · 출하 예정 ${before.pendingShipments?.length || 0}건</p>
            ${entry.transfers ? '<p>돼지 이동 기록 ' + entry.transfers.length + '건</p>' : ''}
            ${before.growerInDate ? '<p>입식일 ' + escape(before.growerInDate) + '</p>' : ''}
            ${before.memo ? '<p class="break-words">메모 · ' + escape(before.memo) + '</p>' : ''}
            <p>칸별 두수 · ${escape(before.penDetails.join(' / '))}</p>` : '';
        return `<article class="border rounded-xl p-3 ${available ? 'border-teal-300 bg-teal-50' : 'border-slate-200 bg-white'}">
            <div class="flex justify-between items-center gap-2 text-sm font-bold"><span>${escape(entry.label)}</span>
                <span class="whitespace-nowrap">${escape(entry.from)} → ${escape(entry.to)}두</span></div>
            <p class="text-[11px] text-slate-500 mt-1">${escape(when)} · 접속 ID ${escape(actor?.slice(-6) || '미상')}</p>
            ${preview || rows || notes ? `<details class="mt-2 text-xs leading-5 text-slate-600" ${available ? 'open' : ''}>
                <summary class="cursor-pointer font-bold">${preview ? '자동 백업 내용' : '변경 내용'}</summary>${preview}${notes}${rows}</details>` : ''}
            ${available ? `<button type="button" data-restore="${escape(entry.id)}" class="mt-3 w-full rounded-xl py-3 text-sm font-bold text-white bg-teal-700 disabled:opacity-50">${justReset ? '초기화 취소' : '백업 복원'} · ${escape(entry.from)}두로 복원</button>`
                : resetKind(kind) ? `<p class="mt-2 text-xs font-bold text-slate-500">${entry.restoredBy ? '복원 완료' : '이후 변경이 있어 조회만 가능합니다.'}</p>` : ''}
        </article>`;
    }

    async function mount(host, history, ref, name, justReset, restored) {
        host.innerHTML = `<div class="flex justify-between items-center"><b>${escape(name)}</b>
            <button type="button" data-refresh class="text-blue-700 text-xs font-bold p-2">새로고침</button></div>
            <p class="text-xs text-slate-500 mb-3">초기화 이후 변경이 없는 배치만 복원할 수 있습니다. 시각은 한국 시간이며 접속 ID는 로그인 식별자의 끝 6자리입니다.</p>
            <p role="status" class="text-sm font-bold mb-2"></p><div data-entries class="space-y-3"></div>
            <button type="button" data-more class="text-blue-700 text-sm font-bold w-full py-3" hidden>이전 기록 더 보기</button>`;
        const list = host.querySelector('[data-entries]'), more = host.querySelector('[data-more]');
        const status = host.querySelector('[role=status]'), refresh = host.querySelector('[data-refresh]');
        let cursor, busy = false;
        async function load(append, message) {
            if (busy) return;
            busy = true;
            more.disabled = refresh.disabled = true;
            status.textContent = '변경 이력을 확인하고 있습니다…';
            if (!append) {cursor = null; list.replaceChildren(); more.hidden = true;}
            try {
                let q = collection(ref).orderBy('at','desc').limit(15);
                if (cursor) q = q.startAfter(cursor);
                const [page, live] = await Promise.all([q.get({source:'server'}), ref.get({source:'server'})]);
                if (!host.isConnected) return;
                const entries = page.docs.map(d => ({...d.data(), id:d.id}));
                list.insertAdjacentHTML('beforeend', entries.map(e =>
                    renderEntry(e, history.restorable(live.data(), e), justReset === e.id)).join(''));
                cursor = page.docs.at(-1);
                more.hidden = entries.length < 15;
                status.textContent = message || (!list.childElementCount ? '아직 변경 이력이 없습니다.' : '');
            } catch {
                status.textContent = (message || '') + ' 이력을 불러오지 못했습니다. 새로고침해 주세요.';
            } finally { busy = false; more.disabled = refresh.disabled = false; }
        }
        list.onclick = async event => {
            const button = event.target.closest('[data-restore]');
            if (!button || busy) return;
            if (!root.confirm(name + '을 초기화 직전으로 복원할까요?\n칸별 두수, 날짜, 메모, 출하 예정 및 숨긴 폐사·도태 기록이 함께 복원됩니다.')) return;
            busy = button.disabled = true;
            let message;
            try {
                await history.restore(ref, button.dataset.restore);
                message = name + ' 복원 완료';
                restored(message);
            } catch (err) {
                message = err.code ? '복원 결과를 확인해 주세요. 서버 연결을 확인하세요.' : err.message;
            } finally { busy = false; }
            if (host.isConnected) await load(false, message);
        };
        more.onclick = () => load(true);
        refresh.onclick = () => load(false);
        await load(false, justReset ? '자동 백업 후 초기화했습니다.' : '');
    }
    root.BatchHistory = {create, equal, collection, resetKind, renderEntry, mount};
})(typeof window === 'undefined' ? module.exports : window);
