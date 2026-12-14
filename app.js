/* 지구조각 — 개인 여행 노트 */
'use strict';
(function () {
  const VERSION = '1.2.0';
  const API = String(window.JIGU_API || '').trim();
  const API_READY = /^https:\/\//.test(API) || /^http:\/\/localhost/.test(API);

  // ───────── 저장소(이 기기) ─────────
  const K = { walk: 'jigu.v1.walk', store: 'jigu.v1.store', time: 'jigu.v1.serverTime', pin: 'jigu.v1.pin', dirty: 'jigu.v1.dirty', opened: 'jigu.v1.opened' };
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 저장 공간 부족 등 */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { } }
  };

  // ───────── 상수 ─────────
  const CATS = [['sight', '🏛', '관광'], ['flight', '✈️', '비행기'], ['transit', '🚇', '대중교통'], ['taxi', '🚕', '택시'], ['food', '🍽', '식사'], ['cafe', '☕', '카페'], ['shop', '🛍', '쇼핑']];
  const CAT = Object.fromEntries(CATS.map(c => [c[0], { icon: c[1], name: c[2] }]));
  const ROUTE = new Set(['transit', 'taxi']);
  const NOPLACE = new Set(['flight']);
  const WISH = { buy: { icon: '🛍', name: '사올 것' }, eat: { icon: '🍜', name: '먹을 것' }, place: { icon: '📍', name: '가고 싶은 곳' } };
  const WALK_LIMIT = 15; // 도보 묶음 기준(분)
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const TYPE_NAME = { trip: '여행', plan: '일정', stay: '숙소', wish: '위시', cbig: '대분류', cgroup: '소분류', citem: '준비물' };
  const FIELD_NAME = {
    title: '내용/제목', time: '시간', endTime: '종료 시간', cat: '카테고리', place: '장소', placeUrl: '지도 링크', from: '출발지', to: '도착지',
    memo: '메모', name: '이름', checked: '체크', done: '완료', planIds: '연결된 일정', start: '시작일', days: '일수', cities: '도시',
    dayCities: '날짜별 도시', emoji: '이모지', inDay: '체크인 날짜', outDay: '체크아웃 날짜', inTime: '체크인 시간', outTime: '체크아웃 시간',
    kind: '종류', order: '순서', day: '날짜'
  };

  // ───────── 상태 ─────────
  const S = {
    store: new Map(),
    dirty: {}, seq: {}, timers: {}, inflight: {}, force: {},
    serverTime: 0, lastSync: 0, online: navigator.onLine, lastErr: false,
    view: { tab: 'trips', tripId: null, sub: 'plan', day: 0, wishKind: 'buy' },
    dayByTrip: {}, edit: false, opened: {}, expanded: new Set(),
    sheet: null, conflicts: [], renderPending: false, slide: '', walk: {}, geoBusy: {}, walkBusy: false, early: undefined, late: undefined
  };

  // ───────── 유틸 ─────────
  const $ = s => document.querySelector(s);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));
  const pad = n => String(n).padStart(2, '0');
  function parseD(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); }
  function ymd(dt) { return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate()); }
  function addDays(s, n) { const d = parseD(s); d.setDate(d.getDate() + n); return ymd(d); }
  function diffDays(a, b) { return Math.round((parseD(b) - parseD(a)) / 86400000); }
  function fmtMD(s) { const d = parseD(s); return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`; }
  function today() { return ymd(new Date()); }
  function fmtTime(ms) { if (!ms) return '-'; const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
  // 시간 입력: 1430, 930, 9, 14:30, 9.5 → HH:MM (잘못되면 null)
  function normTime(v) {
    v = String(v || '').trim();
    if (!v) return '';
    let h, m;
    const c = v.match(/^(\d{1,2})\s*[:.]\s*(\d{1,2})$/);
    if (c) { h = +c[1]; m = +c[2]; }
    else if (/^\d{1,4}$/.test(v)) { if (v.length <= 2) { h = +v; m = 0; } else { h = +v.slice(0, -2); m = +v.slice(-2); } }
    else return null;
    if (h > 23 || m > 59) return null;
    return pad(h) + ':' + pad(m);
  }
  // 자정 넘은 일정은 24:00~29:59로 저장하고 화면에는 '다음날 01:30'처럼 표시
  const isNext = t => !!t && +t.slice(0, 2) >= 24;
  const showT = t => (isNext(t) ? pad(+t.slice(0, 2) - 24) + t.slice(2) : (t || ''));
  const labelT = t => (isNext(t) ? '다음날 ' + showT(t) : (t || ''));
  const timeAttrs = v => `type="text" inputmode="numeric" maxlength="5" placeholder="--:--" data-time="1" data-prev="${esc(v || '')}" autocomplete="off"`;
  const isWide = () => window.matchMedia('(min-width: 860px)').matches;
  const gmapSearch = q => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
  const gmapRoute = (a, b, mode) => `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(a)}&destination=${encodeURIComponent(b)}&travelmode=${mode}`;

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2200);
  }

  // ───────── 데이터 조회 ─────────
  const alive = r => r && !r.deletedAt;
  function isVisible(r, depth) {
    if (!alive(r)) return false;
    if (r.parent && (depth || 0) < 5) { const p = S.store.get(r.parent); if (p && !isVisible(p, (depth || 0) + 1)) return false; }
    return true;
  }
  function list(type, parent) {
    const out = [];
    for (const r of S.store.values()) if (r.type === type && (parent === undefined || r.parent === parent) && isVisible(r)) out.push(r);
    return out;
  }
  const byOrder = (a, b) => (a.data.order ?? 0) - (b.data.order ?? 0) || (a.data.created || 0) - (b.data.created || 0);
  const byTime = (a, b) => {
    const ta = a.data.time || '', tb = b.data.time || '';
    if (ta && !tb) return -1; if (!ta && tb) return 1;
    return ta.localeCompare(tb) || (a.data.created || 0) - (b.data.created || 0);
  };
  const get = id => S.store.get(id);
  const wkind = w => (w.data.kind === 'eat' || w.data.kind === 'place') ? w.data.kind : 'buy';
  const hourOf = p => (p.data.time ? +p.data.time.slice(0, 2) : null);
  const okey = p => (p.data.order ?? (p.data.time ? +p.data.time.slice(3, 5) : 0));
  const bySlot = (a, b) => {
    const ha = hourOf(a), hb = hourOf(b);
    if (ha !== hb) return (ha ?? -1) - (hb ?? -1);
    return okey(a) - okey(b) || (a.data.created || 0) - (b.data.created || 0);
  };
  function plansOfDay(tripId, d) { return list('plan', tripId).filter(p => (p.data.day || 0) === d).sort(bySlot); }
  function plansOfPlace(tripId, placeId) { return list('plan', tripId).filter(p => p.data.placeId === placeId).sort((a, b) => (a.data.day - b.data.day) || bySlot(a, b)); }
  function staysOfDay(tripId, d) { return list('stay', tripId).filter(s => s.data.inDay <= d && d <= s.data.outDay).sort((a, b) => a.data.inDay - b.data.inDay); }
  function wishesOfPlan(tripId, planId) {
    const p = get(planId), pl = p && p.data.placeId;
    return list('wish', tripId).filter(w => wkind(w) !== 'place' && ((w.data.planIds || []).includes(planId) || (pl && (w.data.placeIds || []).includes(pl))));
  }
  function cityOf(trip, d) { const dc = trip.data.dayCities || []; return dc[d] || (trip.data.cities || [])[0] || ''; }

  // ───────── 이 기기 저장 ─────────
  function loadLocal() {
    for (const r of ls.get(K.store, [])) if (r && r.id) S.store.set(r.id, r);
    S.serverTime = ls.get(K.time, 0);
    S.dirty = ls.get(K.dirty, {});
    S.opened = ls.get(K.opened, {});
    S.walk = ls.get(K.walk, {});
  }
  let persistT;
  function persist() { clearTimeout(persistT); persistT = setTimeout(persistNow, 250); }
  function persistNow() {
    clearTimeout(persistT);
    ls.set(K.store, [...S.store.values()]);
    ls.set(K.time, S.serverTime);
    ls.set(K.dirty, S.dirty);
  }

  // ───────── 서버 통신 ─────────
  async function api(action, body) {
    if (!API_READY) throw Object.assign(new Error('noapi'), { noapi: true });
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action, pin: ls.get(K.pin, '') }, body || {})),
        signal: ctrl.signal,
        redirect: 'follow'
      });
      const j = await res.json();
      if (!j.ok && (j.error === 'bad_pin' || j.error === 'no_pin' || j.error === 'locked')) {
        authFail(j.error);
        throw Object.assign(new Error('auth'), { auth: true });
      }
      return j;
    } finally { clearTimeout(t); }
  }

  function setOnline(v) {
    if (S.online === v) return;
    S.online = v; setStatus(); render();
  }

  let pulling = false;
  async function pull() {
    if (pulling || !ls.get(K.pin, '')) return;
    pulling = true;
    try {
      const j = await api('pull', { since: S.serverTime ? S.serverTime - 60000 : 0 });
      if (!j.ok) throw new Error(j.error || 'pull');
      let changed = false;
      for (const r of j.records) if (applyRemote(r)) changed = true;
      S.serverTime = j.serverTime; S.lastSync = Date.now();
      persist();
      setOnline(true);
      if (changed) requestRender();
      retryDirty();
      renderStatus();
    } catch (e) {
      if (!e.auth) setOnline(false);
    } finally { pulling = false; }
  }

  function applyRemote(r) {
    const l = S.store.get(r.id);
    if (l && l.version >= r.version) return false;
    if (S.dirty[r.id] || S.inflight[r.id]) return false; // 내가 고치는 중 → 저장할 때 충돌로 확인
    S.store.set(r.id, r);
    return true;
  }

  function queueSave(id, op, delay) {
    if (S.dirty[id] === 'remove' && op === 'save') return;
    S.dirty[id] = op;
    S.seq[id] = (S.seq[id] || 0) + 1;
    persist(); setStatus();
    clearTimeout(S.timers[id]);
    S.timers[id] = setTimeout(() => send(id), delay);
  }

  async function send(id) {
    clearTimeout(S.timers[id]); delete S.timers[id];
    const op = S.dirty[id];
    if (!op || S.inflight[id]) return;
    if (S.conflicts.some(c => c.id === id)) return;
    const rec = S.store.get(id);
    if (!rec) { delete S.dirty[id]; return; }
    S.inflight[id] = true; setStatus();
    const sentSeq = S.seq[id];
    const force = !!S.force[id];
    try {
      const j = op === 'remove'
        ? await api('remove', { id, baseVersion: rec.version, force: true })
        : await api('save', { record: { id, type: rec.type, parent: rec.parent, data: rec.data }, baseVersion: rec.version, force });
      if (j.ok) {
        delete S.force[id];
        S.lastErr = false;
        const cur = S.store.get(id);
        if (j.record && cur) {
          cur.version = j.record.version; cur.updatedAt = j.record.updatedAt;
          if (op === 'remove') cur.deletedAt = j.record.deletedAt;
        }
        if (S.seq[id] === sentSeq) delete S.dirty[id];
        persist();
      } else if (j.error === 'conflict') {
        S.conflicts.push({ id, server: j.server });
        showConflict();
      } else {
        S.lastErr = true;
        setTimeout(() => { if (S.dirty[id] && !S.timers[id]) send(id); }, 10000);
      }
    } catch (e) {
      if (!e.auth) setOnline(false);
    } finally {
      delete S.inflight[id];
      if (S.dirty[id] && S.seq[id] !== sentSeq && !S.timers[id] && S.online) send(id);
      setStatus();
    }
  }

  function retryDirty() {
    for (const id of Object.keys(S.dirty)) if (!S.timers[id] && !S.inflight[id]) send(id);
  }

  async function flushAll() {
    const ids = Object.keys(S.dirty);
    await Promise.all(ids.map(id => send(id)));
    // 진행 중이던 저장이 끝날 때까지 잠시 대기
    for (let i = 0; i < 40 && Object.keys(S.inflight).length; i++) await new Promise(r => setTimeout(r, 250));
  }

  function setStatus() {
    renderStatus();
  }

  // ───────── 데이터 변경 ─────────
  function canEdit() { return S.online && API_READY; }
  function update(id, patch, delay) {
    const r = S.store.get(id);
    if (!r || !canEdit()) return;
    r.data = Object.assign({}, r.data, patch);
    persist();
    queueSave(id, 'save', delay ?? 1000);
  }
  function create(type, parent, data) {
    if (!canEdit()) return null;
    const r = { id: uid(), type, parent: parent || '', data: Object.assign({ created: Date.now() }, data), version: 0, updatedAt: 0, deletedAt: 0 };
    S.store.set(r.id, r);
    persist();
    queueSave(r.id, 'save', 0);
    return r;
  }
  function removeRec(id) {
    const r = S.store.get(id);
    if (!r || !canEdit()) return;
    r.deletedAt = Date.now();
    persist();
    queueSave(id, 'remove', 0);
  }
  async function restoreRec(id) {
    if (!canEdit()) return;
    try {
      const j = await api('restore', { id });
      if (j.ok && j.record) { S.store.set(id, j.record); delete S.dirty[id]; persist(); toast('복구했어요'); render(); }
    } catch (e) { toast('연결이 안 돼서 복구하지 못했어요'); }
  }

  // ───────── 렌더링 ─────────
  function editingFocus() {
    const a = document.activeElement;
    return a && a.matches && a.matches('input:not([type=checkbox]),textarea,select') && a.closest('#main,#sheet') && !a.closest('.addline');
  }
  // 입력 중이거나 누르는 중에는 화면을 다시 그리지 않음 (탭한 버튼·칸이 사라지는 것 방지)
  let rT = null;
  function requestRender() {
    if (rT) return;
    rT = setTimeout(() => {
      rT = null;
      if (editingFocus() || S.ptr) { S.renderPending = true; return; }
      render();
    }, 0);
  }
  function flushPending() {
    setTimeout(() => { if (S.renderPending && !editingFocus() && !S.ptr) render(); }, 0);
  }
  document.addEventListener('focusout', flushPending);
  document.addEventListener('pointerdown', () => { S.ptr = true; }, true);
  const ptrUp = () => setTimeout(() => { S.ptr = false; flushPending(); }, 0);
  document.addEventListener('pointerup', ptrUp, true);
  document.addEventListener('pointercancel', ptrUp, true);

  function render() {
    S.renderPending = false;
    if (!ls.get(K.pin, '')) { renderPin(); return; }
    document.body.classList.toggle('ro', !canEdit());
    $('#app').hidden = false; $('#pin').hidden = true;
    renderStatus();
    // 위시 추가 칸에 입력 중이면 다시 그린 뒤에도 그대로 이어서 입력
    const a = document.activeElement, keep = a && a.closest && a.closest('.addline') ? { v: a.value, s: a.selectionStart } : null;
    renderMain();
    if (keep) { const i = document.querySelector('.addline input'); if (i) { i.value = keep.v; i.focus(); try { i.setSelectionRange(keep.s, keep.s); } catch (e) { } } }
    renderNav();
    renderSheet();
  }

  function renderStatus() {
    const el = $('#status'); if (!el) return;
    const n = Object.keys(S.dirty).length;
    let cls, txt;
    if (!API_READY) { cls = 'err'; txt = '서버 주소 없음'; }
    else if (!S.online) { cls = 'off'; txt = '오프라인 · 보기만'; }
    else if (S.conflicts.length) { cls = 'err'; txt = '충돌 확인 필요'; }
    else if (S.lastErr) { cls = 'err'; txt = '저장 실패 · 재시도'; }
    else if (n) { cls = 'ing'; txt = '저장 중…'; }
    else { cls = 'ok'; txt = '저장됨 ✓'; }
    el.className = 'status ' + cls; el.textContent = txt;
    const ob = $('#offbar'); if (ob) ob.hidden = S.online || !API_READY;
  }

  function renderNav() {
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.view.tab));
    $('#back').hidden = !S.view.tripId;
    const t = S.view.tripId && get(S.view.tripId);
    $('#title').textContent = t ? `${t.data.emoji || '🌏'} ${t.data.title || '제목 없는 여행'}` : '지구조각 🌏';
  }

  function renderMain() {
    const m = $('#main');
    if (S.view.tripId) {
      const t = get(S.view.tripId);
      if (!t || !isVisible(t)) { S.view.tripId = null; return renderMain(); }
      m.innerHTML = tripView(t);
      if (S.view.sub === 'wish' && S.view.wishKind === 'place') setTimeout(geoSweep, 0);
      return;
    }
    if (S.view.tab === 'trips') m.innerHTML = tripsView(false);
    else if (S.view.tab === 'archive') m.innerHTML = tripsView(true);
    else m.innerHTML = checklistView();
  }

  // ── 여행 목록 ──
  function ddayLabel(t) {
    const d = diffDays(today(), t.data.start);
    if (d > 0) return 'D-' + d;
    if (d === 0) return 'D-DAY';
    return -d < t.data.days ? 'Day ' + (-d + 1) : '다녀옴';
  }
  function periodText(t) {
    const n = t.data.days || 1;
    const end = addDays(t.data.start, n - 1);
    return `${fmtMD(t.data.start)} – ${fmtMD(end)} · ${n > 1 ? (n - 1) + '박 ' : ''}${n}일`;
  }
  function tripsView(archived) {
    const trips = list('trip').filter(t => !!t.data.done === archived)
      .sort((a, b) => archived ? b.data.start.localeCompare(a.data.start) : a.data.start.localeCompare(b.data.start));
    let h = '';
    if (!archived) h += `<button class="btn primary wide-btn" data-act="newTrip" ${canEdit() ? '' : 'disabled'}>+ 새 여행</button>`;
    if (!trips.length) h += `<div class="empty">${archived ? '완료한 여행이 여기에 보관돼요.' : '아직 여행이 없어요.<br>새 여행을 추가해 보세요.'}</div>`;
    h += '<div class="cards">' + trips.map(t => `
      <button class="card trip" data-act="openTrip" data-id="${t.id}">
        <div class="t-emoji">${esc(t.data.emoji || '🌏')}</div>
        <div class="t-body">
          <div class="t-title">${esc(t.data.title || '제목 없는 여행')}</div>
          <div class="t-sub">${esc(periodText(t))}</div>
          <div class="t-sub">${esc((t.data.cities || []).join(' · '))}</div>
        </div>
        ${archived ? '' : `<div class="dday">${ddayLabel(t)}</div>`}
      </button>`).join('') + '</div>';
    return h;
  }

  // ── 여행 상세 ──
  function tripView(t) {
    const ro = !canEdit() || t.data.done;
    let h = `<div class="trip-head">
      <div class="th-sub">${esc(periodText(t))}${(t.data.cities || []).length ? ' · ' + esc(t.data.cities.join(', ')) : ''}</div>
      <div class="th-btns">
        ${t.data.done
          ? `<button class="btn" data-act="reopenTrip" ${canEdit() ? '' : 'disabled'}>다시 열기</button>`
          : `<button class="btn" data-act="editTrip" ${ro ? 'disabled' : ''}>✏️ 여행 정보</button>
             <button class="btn" data-act="doneTrip" ${ro ? 'disabled' : ''}>✔ 완료</button>`}
      </div></div>`;
    if (t.data.done) h += `<div class="banner">📦 보관된 여행이에요 · 읽기 전용</div>`;
    h += `<div class="seg">
      <button class="${S.view.sub === 'plan' ? 'on' : ''}" data-act="sub" data-v="plan">📅 일정</button>
      <button class="${S.view.sub === 'wish' ? 'on' : ''}" data-act="sub" data-v="wish">⭐ 위시리스트</button></div>`;
    h += S.view.sub === 'plan' ? planView(t, ro) : wishView(t, ro);
    return h;
  }

  function planView(t, ro) {
    const n = t.data.days || 1;
    let d = Math.min(Math.max(S.view.day, 0), n - 1); S.view.day = d;
    let h = '<div class="chips" id="chips">';
    for (let i = 0; i < n; i++) {
      h += `<button class="chip ${i === d ? 'on' : ''}" data-act="day" data-v="${i}">Day${i + 1}<small>${fmtMD(addDays(t.data.start, i))}</small></button>`;
    }
    h += '</div>';
    const date = addDays(t.data.start, d);
    h += `<div class="daywrap">
      <button class="arrow l" data-act="dayStep" data-v="-1" ${d === 0 ? 'disabled' : ''}>‹</button>
      <div class="day ${S.slide}" id="dayPanel">
        <div class="day-head">
          <div class="day-title">Day ${d + 1} · ${fmtMD(date)}</div>
          ${(t.data.cities || []).length > 1 && !ro
            ? `<select class="city-sel" data-act-change="dayCity">${(t.data.cities).map(c => `<option ${c === cityOf(t, d) ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`
            : `<div class="city">${esc(cityOf(t, d))}</div>`}
        </div>`;
    S.slide = '';
    // 숙소
    const stays = staysOfDay(t.id, d);
    h += '<div class="stays">';
    for (const s of stays) {
      const sd = s.data;
      const tag = d === sd.inDay ? `체크인${sd.inTime ? ' ' + esc(sd.inTime) : ''}` : d === sd.outDay ? `체크아웃${sd.outTime ? ' ' + esc(sd.outTime) : ''}` : '숙박';
      const url = sd.placeUrl || (sd.name ? gmapSearch(sd.name + ' ' + cityOf(t, sd.inDay)) : '');
      h += `<div class="stay ${d === sd.outDay ? 'out' : ''}" data-act="openStay" data-id="${s.id}">
        <span>🏨</span><b>${esc(sd.name || '숙소')}</b><span class="tag">${tag}</span>
        ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener" class="maplink">📍</a>` : ''}
        ${sd.memo ? `<div class="smemo">${esc(sd.memo)}</div>` : ''}</div>`;
    }
    if (!ro) h += `<button class="btn ghost small" data-act="newStay">+ 숙소</button>`;
    h += '</div>';
    // 일정: 1시간 단위 시간표
    h += timeGrid(t, d, ro);
    h += `</div><button class="arrow r" data-act="dayStep" data-v="1" ${d === n - 1 ? 'disabled' : ''}>›</button></div>`;
    return h;
  }

  function timeGrid(t, d, ro) {
    const plans = plansOfDay(t.id, d);
    const untimed = plans.filter(p => hourOf(p) === null);
    const inRange = (a, b) => plans.filter(p => { const hr = hourOf(p); return hr !== null && hr >= a && hr <= b; });
    const earlyN = inRange(0, 5).length, lateN = inRange(24, 29).length;
    const earlyOpen = S.early ?? earlyN > 0, lateOpen = S.late ?? lateN > 0;
    const rows = (a, b, lbl) => { let x = ''; for (let hr = a; hr <= b; hr++) x += gridRow(t, String(hr), lbl(hr), plans.filter(p => hourOf(p) === hr), ro); return x; };
    let h = `<div class="tgrid ${ro ? 'ro' : ''}" id="tgrid">`;
    if (untimed.length) h += gridRow(t, '', '시간 미정', untimed, ro);
    h += `<button class="tgl" data-act="tglEarly">${earlyOpen ? '▲' : '▼'} 새벽 0시 ~ 5시${earlyN ? ` <b>${earlyN}</b>` : ''} <small>${earlyOpen ? '접기' : '펼치기'}</small></button>`;
    if (earlyOpen) h += rows(0, 5, hr => pad(hr) + ':00');
    h += rows(6, 23, hr => pad(hr) + ':00');
    h += `<button class="tgl" data-act="tglLate">${lateOpen ? '▲' : '▼'} 자정 이후 · 다음날 0시 ~ 5시${lateN ? ` <b>${lateN}</b>` : ''} <small>${lateOpen ? '접기' : '펼치기'}</small></button>`;
    if (lateOpen) h += rows(24, 29, hr => `<span class="nx">다음날</span>${pad(hr - 24)}:00`);
    return h + `</div><div class="hint center">빈 칸을 누르면 그 시간에 일정이 추가돼요 · 시간(왼쪽)을 누르면 분까지 직접 입력 · ⠿ 를 끌어서 옮기기</div>`;
  }

  function gridRow(t, hour, label, items, ro) {
    return `<div class="trow" data-hour="${hour}">
      <div class="tlabel" ${hour !== '' && !ro ? `data-act="newAt" data-v="${hour}" data-focus="time"` : ''}>${label}</div>
      <div class="tcell" ${hour !== '' && !ro ? `data-act="newAt" data-v="${hour}"` : ''}>${items.map(p => planCard(t, p, ro)).join('')}</div>
    </div>`;
  }

  function placeLinks(t, p) {
    const pd = p.data, city = cityOf(t, pd.day || 0);
    if (ROUTE.has(pd.cat)) {
      if (!pd.from && !pd.to) return '';
      const url = gmapRoute((pd.from || '') + ' ' + city, (pd.to || '') + ' ' + city, pd.cat === 'taxi' ? 'driving' : 'transit');
      return `<a href="${esc(url)}" target="_blank" rel="noopener">🧭 ${esc(pd.from || '?')} → ${esc(pd.to || '?')}</a>`;
    }
    if (NOPLACE.has(pd.cat)) return '';
    if (!pd.place && !pd.placeUrl) return '';
    const url = pd.placeUrl || gmapSearch(pd.place + ' ' + city);
    return `<a href="${esc(url)}" target="_blank" rel="noopener">📍 ${esc(pd.place || '지도 열기')}</a>`;
  }

  function wishBadges(t, p) {
    const ws = wishesOfPlan(t.id, p.id);
    if (!ws.length) return '';
    const b = ws.filter(w => w.data.kind !== 'eat').length, e = ws.filter(w => w.data.kind === 'eat').length;
    return `<button class="badge" data-act="toggleWish" data-id="${p.id}">${b ? '🛍' + b : ''}${b && e ? ' ' : ''}${e ? '🍜' + e : ''}</button>`;
  }
  function wishExpand(t, p) {
    if (!S.expanded.has(p.id)) return '';
    const ws = wishesOfPlan(t.id, p.id);
    if (!ws.length) return '';
    const ro = !canEdit() || t.data.done;
    return `<div class="wexp">${ws.map(w => `<label class="wx ${w.data.done ? 'done' : ''}">
      <input type="checkbox" data-id="${w.id}" data-f="done" ${w.data.done ? 'checked' : ''} ${ro ? 'disabled' : ''}>
      <span>${WISH[w.data.kind === 'eat' ? 'eat' : 'buy'].icon} ${esc(w.data.name)}</span></label>`).join('')}</div>`;
  }

  function planCard(t, p, ro) {
    const pd = p.data, c = CAT[pd.cat] || CAT.sight;
    const links = placeLinks(t, p);
    return `<div class="pwrap" data-pid="${p.id}"><div class="pcard cat-${esc(pd.cat || 'sight')}" data-act="openPlan" data-id="${p.id}">
      ${ro ? '' : `<span class="handle" data-drag="${p.id}" aria-label="끌어서 옮기기">⠿</span>`}
      <div class="pbody">
        <div class="ptitle"><span class="cat">${c.icon}</span>${pd.time ? `<span class="ptm">${isNext(pd.time) ? '<i>다음날</i> ' : ''}${esc(showT(pd.time))}${pd.endTime ? '~' + esc(pd.endTime) : ''}</span>` : ''}${esc(pd.title || c.name)}</div>
        ${links ? `<div class="psub">${links}</div>` : ''}
        ${pd.memo ? `<div class="pmemo">${esc(pd.memo)}</div>` : ''}
      </div>
      ${wishBadges(t, p)}
    </div>${wishExpand(t, p)}</div>`;
  }

  // ── 위시리스트 ──
  function wishView(t, ro) {
    const k = S.view.wishKind;
    const all = list('wish', t.id);
    const items = all.filter(w => wkind(w) === k).sort(byOrder);
    let h = `<div class="seg small three">${Object.entries(WISH).map(([key, v]) => `<button class="${k === key ? 'on' : ''}" data-act="wishKind" data-v="${key}">${v.icon} ${v.name} <small>${all.filter(w => wkind(w) === key).length}</small></button>`).join('')}</div>`;
    const ph = { buy: '사오고 싶은 물건', eat: '먹어보고 싶은 음식', place: '가고 싶은 곳 이름' }[k];
    if (!ro) h += `<form class="addline" data-act-submit="addWish"><input name="name" placeholder="${WISH[k].icon} ${ph} 입력 후 Enter" autocomplete="off"><button class="btn primary">추가</button></form>`;
    if (k === 'place') return h + placeList(t, items, ro);
    h += '<div class="wlist">';
    if (!items.length) h += `<div class="empty small">아직 없어요.</div>`;
    for (const w of items) h += wishItem(t, w, ro);
    return h + '</div>';
  }

  function planChip(p) {
    return `<span class="pchip" data-act="gotoPlan" data-id="${p.id}">Day${(p.data.day || 0) + 1} ${esc(labelT(p.data.time))} ${(CAT[p.data.cat] || CAT.sight).icon} ${esc(p.data.title || '')}</span>`;
  }

  function wishItem(t, w, ro) {
    const plans = (w.data.planIds || []).map(get).filter(p => p && isVisible(p)).sort((a, b) => (a.data.day - b.data.day) || bySlot(a, b));
    const places = (w.data.placeIds || []).map(get).filter(x => x && isVisible(x));
    return `<div class="witem ${w.data.done ? 'done' : ''}">
      <input type="checkbox" data-id="${w.id}" data-f="done" ${w.data.done ? 'checked' : ''} ${ro ? 'disabled' : ''}>
      <div class="wbody" data-act="openWish" data-id="${w.id}">
        <div class="wname">${esc(w.data.name)}</div>
        ${w.data.memo ? `<div class="pmemo">${esc(w.data.memo)}</div>` : ''}
        ${plans.length || places.length ? `<div class="wplans">${places.map(x => `<span class="pchip place" data-act="openWish" data-id="${x.id}">📍 ${esc(x.data.name)}</span>`).join('')}${plans.map(planChip).join('')}</div>` : ''}
      </div></div>`;
  }

  // ── 가고 싶은 곳: 도보 15분 묶음 ──
  function placeKey(t, w) { return [w.data.placeUrl || '', w.data.name || '', w.data.city || (t.data.cities || [])[0] || ''].join('|'); }
  function placeUrl(t, w) {
    if (w.data.placeUrl) return w.data.placeUrl;
    return gmapSearch((w.data.name || '') + ' ' + (w.data.city || (t.data.cities || [])[0] || ''));
  }
  function distKm(a, b) {
    const R = 6371, rad = x => x * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const q = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(q));
  }
  const wkey = (a, b) => { const k1 = a.lat.toFixed(5) + ',' + a.lng.toFixed(5), k2 = b.lat.toFixed(5) + ',' + b.lng.toFixed(5); return k1 < k2 ? k1 + '|' + k2 : k2 + '|' + k1; };
  // 도보 시간(분): 구글 길찾기 결과, 없으면 undefined
  function walkMin(a, b) {
    const d = distKm(a.data, b.data);
    if (d > 1.6) return 99; // 직선 1.6km 넘으면 15분 안에 못 감
    const v = S.walk[wkey(a.data, b.data)];
    return v === undefined ? undefined : (v === null ? Math.round(d * 1.3 / 0.08) : v);
  }
  function groupPlaces(places) {
    const geo = places.filter(w => typeof w.data.lat === 'number');
    const near = new Map(geo.map(w => [w.id, []]));
    let missing = false;
    for (let i = 0; i < geo.length; i++) for (let j = i + 1; j < geo.length; j++) {
      const m = walkMin(geo[i], geo[j]);
      if (m === undefined) { missing = true; continue; }
      if (m <= WALK_LIMIT) { near.get(geo[i].id).push([geo[j], m]); near.get(geo[j].id).push([geo[i], m]); }
    }
    const used = new Set(), groups = [];
    const order = geo.slice().sort((a, b) => near.get(b.id).length - near.get(a.id).length || byOrder(a, b));
    for (const w of order) {
      if (used.has(w.id)) continue;
      const g = [w]; used.add(w.id);
      for (const [x] of near.get(w.id).slice().sort((a, b) => a[1] - b[1])) {
        if (used.has(x.id)) continue;
        if (g.every(y => { const m = walkMin(x, y); return m !== undefined && m <= WALK_LIMIT; })) { g.push(x); used.add(x.id); }
      }
      groups.push(g);
    }
    return { groups: groups.filter(g => g.length > 1), singles: groups.filter(g => g.length === 1).map(g => g[0]), missing };
  }

  function placeList(t, items, ro) {
    if (!items.length) return `<div class="wlist"><div class="empty small">가고 싶은 곳을 추가하면<br>걸어서 ${WALK_LIMIT}분 안에 있는 곳끼리 자동으로 묶어 줘요.</div></div>`;
    const pending = items.filter(w => w.data.geoKey !== placeKey(t, w));
    const failed = items.filter(w => w.data.geoKey === placeKey(t, w) && typeof w.data.lat !== 'number');
    const ready = items.filter(w => w.data.geoKey === placeKey(t, w) && typeof w.data.lat === 'number');
    const { groups, singles, missing } = groupPlaces(ready);
    let h = '';
    if (pending.length || missing) h += `<div class="hint center">🔎 구글 지도에서 위치와 도보 시간을 확인하는 중…</div>`;
    groups.forEach((g, gi) => {
      h += `<div class="pgroup"><div class="pg-head">🚶 도보 ${WALK_LIMIT}분 묶음 ${gi + 1} <small>${g.length}곳</small></div>`;
      g.forEach((w, i) => { h += placeItem(t, w, ro, i ? walkMin(g[i - 1], w) : null); });
      h += '</div>';
    });
    const rest = singles.concat(pending, failed).filter((w, i, a) => a.indexOf(w) === i);
    if (rest.length) {
      h += `<div class="pgroup solo">${groups.length ? `<div class="pg-head">따로 있는 곳</div>` : ''}`;
      for (const w of rest) h += placeItem(t, w, ro, null);
      h += '</div>';
    }
    return h;
  }

  function placeItem(t, w, ro, walk) {
    const wd = w.data, key = placeKey(t, w);
    const plans = plansOfPlace(t.id, w.id);
    const wishes = list('wish', t.id).filter(x => wkind(x) !== 'place' && (x.data.placeIds || []).includes(w.id));
    let status = '';
    if (wd.geoKey !== key) status = '<span class="geo wait">위치 찾는 중…</span>';
    else if (typeof wd.lat !== 'number') status = '<span class="geo bad">⚠ 위치를 못 찾았어요 · 눌러서 구글맵 링크를 넣어 주세요</span>';
    return `${walk != null ? `<div class="walkgap">🚶 약 ${walk}분</div>` : ''}<div class="witem place ${wd.done ? 'done' : ''}">
      <input type="checkbox" data-id="${w.id}" data-f="done" ${wd.done ? 'checked' : ''} ${ro ? 'disabled' : ''} title="다녀왔어요">
      <div class="wbody" data-act="openWish" data-id="${w.id}">
        <div class="wname">${esc(wd.name)} <a class="maplink" href="${esc(placeUrl(t, w))}" target="_blank" rel="noopener">📍</a></div>
        ${status}${wd.memo ? `<div class="pmemo">${esc(wd.memo)}</div>` : ''}
        ${wishes.length || plans.length ? `<div class="wplans">${wishes.map(x => `<span class="pchip">${WISH[wkind(x)].icon} ${esc(x.data.name)}</span>`).join('')}${plans.map(planChip).join('')}</div>` : ''}
      </div>
      ${ro ? '' : `<button class="btn small" data-act="placeToPlan" data-id="${w.id}">＋일정</button>`}
    </div>`;
  }

  // 위치 찾기와 도보 시간 계산 (화면을 그린 뒤 필요한 것만 서버에 요청)
  function geoSweep() {
    const t = curTrip();
    if (!t || !canEdit() || S.view.sub !== 'wish') return;
    const places = list('wish', t.id).filter(w => wkind(w) === 'place');
    for (const w of places) {
      const key = placeKey(t, w);
      if (w.data.geoKey === key || S.geoBusy[w.id] || !w.data.name) continue;
      S.geoBusy[w.id] = key;
      api('geo', { query: (w.data.name || '') + ' ' + (w.data.city || (t.data.cities || [])[0] || ''), url: w.data.placeUrl || '' })
        .then(j => {
          const cur = get(w.id);
          if (!j.ok || !cur || placeKey(t, cur) !== key) return;
          update(w.id, j.notFound ? { geoKey: key, lat: null, lng: null, addr: '' } : { geoKey: key, lat: j.lat, lng: j.lng, addr: j.addr || '' }, 300);
          requestRender();
        })
        .catch(() => { })
        .finally(() => { delete S.geoBusy[w.id]; });
    }
    if (S.walkBusy) return;
    const ready = places.filter(w => w.data.geoKey === placeKey(t, w) && typeof w.data.lat === 'number');
    const pairs = [];
    for (let i = 0; i < ready.length; i++) for (let j = i + 1; j < ready.length; j++) {
      if (walkMin(ready[i], ready[j]) === undefined) pairs.push([ready[i].data, ready[j].data]);
    }
    if (!pairs.length) return;
    const batch = pairs.slice(0, 20);
    S.walkBusy = true;
    api('walk', { pairs: batch.map(([a, b]) => ({ a: [a.lat, a.lng], b: [b.lat, b.lng] })) })
      .then(j => {
        if (!j.ok) return;
        batch.forEach(([a, b], i) => { S.walk[wkey(a, b)] = j.minutes[i] == null ? null : j.minutes[i]; });
        ls.set(K.walk, S.walk);
        requestRender();
      })
      .catch(() => { })
      .finally(() => { S.walkBusy = false; if (pairs.length > batch.length) setTimeout(geoSweep, 300); });
  }

  // ── 체크리스트 ──
  function checklistView() {
    const ro = !canEdit();
    const ed = S.edit && !ro;
    const bigs = list('cbig').sort(byOrder);
    let h = `<div class="cl-head"><h2>준비물 체크리스트</h2><div class="th-btns">
      <button class="btn ${ed ? 'primary' : ''}" data-act="toggleEdit" ${ro ? 'disabled' : ''}>${ed ? '편집 끝' : '편집'}</button>
      <button class="btn" data-act="uncheckAll" ${ro ? 'disabled' : ''}>전체 해제</button></div></div>`;
    for (const b of bigs) {
      const groups = list('cgroup', b.id).sort(byOrder);
      h += `<section class="big">`;
      h += ed
        ? `<div class="edrow big-ed"><input data-id="${b.id}" data-f="name" value="${esc(b.data.name)}">${moveBtns(b)}</div>`
        : `<h3>${esc(b.data.name)}</h3>`;
      for (const g of groups) {
        const items = list('citem', g.id).sort(byOrder);
        const col = !S.opened[g.id]; // 기본은 닫힘
        h += `<div class="grp">`;
        h += ed
          ? `<div class="edrow grp-ed"><input data-id="${g.id}" data-f="name" value="${esc(g.data.name)}">${moveBtns(g)}</div>`
          : `<button class="grp-t" data-act="collapse" data-id="${g.id}"><span class="tri ${col ? 'c' : ''}">▼</span>${esc(g.data.name)}</button>`;
        if (!col || ed) {
          for (const it of items) {
            h += ed
              ? `<div class="edrow item-ed"><input data-id="${it.id}" data-f="name" value="${esc(it.data.name)}">${moveBtns(it)}</div>`
              : `<label class="citem ${it.data.checked ? 'on' : ''}"><input type="checkbox" data-id="${it.id}" data-f="checked" ${it.data.checked ? 'checked' : ''} ${ro ? 'disabled' : ''}><span>${esc(it.data.name)}</span></label>`;
          }
          if (ed) h += `<button class="btn ghost small" data-act="addCitem" data-id="${g.id}">+ 항목</button>`;
        }
        h += `</div>`;
      }
      if (ed) h += `<button class="btn ghost small" data-act="addCgroup" data-id="${b.id}">+ 소분류</button>`;
      h += `</section>`;
    }
    if (ed) h += `<button class="btn ghost" data-act="addCbig">+ 대분류</button>`;
    return h;
  }
  function moveBtns(r) {
    return `<button class="icon" data-act="move" data-id="${r.id}" data-v="-1">↑</button><button class="icon" data-act="move" data-id="${r.id}" data-v="1">↓</button><button class="icon" data-act="delRec" data-id="${r.id}">🗑</button>`;
  }

  // ───────── 아래에서 올라오는 편집창 ─────────
  function openSheet(s) { S.sheet = s; renderSheet(true); }
  function closeSheet() { S.sheet = null; renderSheet(); render(); }
  function sheetTarget() { return S.sheet && (S.sheet.id ? get(S.sheet.id) : S.sheet.draft); }

  function renderSheet(fresh) {
    const el = $('#sheet'), bg = $('#sheetbg');
    if (!S.sheet) { el.hidden = true; bg.hidden = true; el.innerHTML = ''; return; }
    if (!fresh && editingFocus() && el.contains(document.activeElement)) { S.renderPending = true; return; }
    const tgt = sheetTarget();
    if (S.sheet.id && (!tgt || !isVisible(tgt))) { S.sheet = null; return renderSheet(); }
    const fn = { plan: planSheet, trip: tripSheet, stay: staySheet, wish: wishSheet, settings: settingsSheet, trash: trashSheet }[S.sheet.kind];
    el.innerHTML = `<div class="grab"></div>` + fn(tgt);
    el.hidden = false; bg.hidden = false;
    if (fresh) {
      el.scrollTop = 0;
      const f = S.sheet.focus ? el.querySelector(`[data-sf="${S.sheet.focus}"]`) : el.querySelector('[autofocus]');
      if (f && (isWide() || S.sheet.focus)) { f.focus(); if (f.select) f.select(); }
    }
  }

  const ROflag = () => !canEdit() || (S.view.tripId && get(S.view.tripId) && get(S.view.tripId).data.done);
  function sfInput(tgt, f, label, ph, type, extra) {
    const v = tgt.data[f] ?? '';
    if (type === 'time') return `<label class="fld"><span>${label}</span><input class="tinput" ${timeAttrs(v)} data-sf="${f}" value="${esc(v)}" ${ROflag() ? 'disabled' : ''}></label>`;
    return `<label class="fld"><span>${label}</span><input type="${type || 'text'}" data-sf="${f}" value="${esc(v)}" placeholder="${esc(ph || '')}" ${ROflag() ? 'disabled' : ''} ${extra || ''}></label>`;
  }
  function sfText(tgt, f, label, ph) {
    return `<label class="fld"><span>${label}</span><textarea data-sf="${f}" rows="3" placeholder="${esc(ph || '')}" ${ROflag() ? 'disabled' : ''}>${esc(tgt.data[f] || '')}</textarea></label>`;
  }
  function sheetFoot(tgt, delAct) {
    if (S.sheet.draft) return `<div class="sfoot"><button class="btn" data-act="closeSheet">취소</button><button class="btn primary" data-act="commitDraft">추가</button></div>`;
    return `<div class="sfoot">${ROflag() ? '' : `<button class="btn danger" data-act="${delAct}">삭제</button>`}<button class="btn primary" data-act="closeSheet">닫기</button></div>`;
  }

  function planSheet(p) {
    const t = get(S.view.tripId), pd = p.data, ro = ROflag();
    let h = `<h3>${S.sheet.draft ? '일정 추가' : '일정'}</h3>`;
    const src = pd.placeId && get(pd.placeId);
    if (src && isVisible(src)) h += `<div class="fromplace">📍 가고 싶은 곳 「${esc(src.data.name)}」에서 추가한 일정</div>`;
    const st = showT(pd.time);
    h += `<div class="row2"><div class="fld"><span>시간</span><input class="tinput" ${timeAttrs(st)} data-sf="time" value="${esc(st)}" ${ro ? 'disabled' : ''}>
        <label class="nextday"><input type="checkbox" data-nextday="1" ${isNext(pd.time) ? 'checked' : ''} ${ro ? 'disabled' : ''}> 다음날 새벽(자정 이후)</label></div>
      ${sfInput(p, 'endTime', '종료 시간 (선택)', '', 'time')}</div>`;
    h += `<div class="fld"><span>카테고리</span><div class="catgrid">${CATS.map(c => `<button class="catbtn ${pd.cat === c[0] ? 'on' : ''}" data-act="setCat" data-v="${c[0]}" ${ro ? 'disabled' : ''}>${c[1]}<small>${c[2]}</small></button>`).join('')}</div></div>`;
    h += sfInput(p, 'title', '내용', '예: 아사쿠사 산책', 'text', 'autofocus');
    if (ROUTE.has(pd.cat)) {
      h += `<div class="row2">${sfInput(p, 'from', '출발지', '예: 도쿄역')}${sfInput(p, 'to', '도착지', '예: 시부야역')}</div>`;
      h += `<div class="hint">출발지와 도착지를 적으면 구글맵 길찾기 링크가 만들어져요.</div>`;
    } else if (!NOPLACE.has(pd.cat)) {
      h += placePicker(t, p, ro);
      h += sfInput(p, 'place', '장소 이름', '이름만 적어도 구글맵에서 찾아줘요');
      h += sfInput(p, 'placeUrl', '구글맵 링크 (선택)', '구글맵 공유 링크 붙여넣기', 'url');
    }
    const link = placeLinks(t, p); if (link) h += `<div class="linkline">${link}</div>`;
    h += sfText(p, 'memo', '메모', '예약번호, 운영시간 등');
    // 날짜 이동
    const n = t.data.days || 1;
    h += `<label class="fld"><span>날짜</span><select data-sf="day" ${ro ? 'disabled' : ''}>${Array.from({ length: n }, (_, i) => `<option value="${i}" ${(pd.day || 0) === i ? 'selected' : ''}>Day ${i + 1} · ${fmtMD(addDays(t.data.start, i))}</option>`).join('')}</select></label>`;
    // 위시 연결
    const ws = list('wish', t.id).filter(w => wkind(w) !== 'place').sort((a, b) => wkind(a).localeCompare(wkind(b)) || byOrder(a, b));
    const linked = w => S.sheet.draft ? (S.sheet.draft.wishIds || []).includes(w.id) : (w.data.planIds || []).includes(p.id);
    const viaPlace = w => pd.placeId && (w.data.placeIds || []).includes(pd.placeId);
    h += `<div class="fld"><span>여기서 할 위시</span>${ws.length ? `<div class="linklist">${ws.map(w => `<label class="lk-row"><input type="checkbox" data-linkwish="${w.id}" ${linked(w) || viaPlace(w) ? 'checked' : ''} ${ro || viaPlace(w) ? 'disabled' : ''}><span>${WISH[wkind(w)].icon} ${esc(w.data.name)}${viaPlace(w) ? ' <small class="muted">(장소에 연결됨)</small>' : ''}</span></label>`).join('')}</div>` : '<div class="hint">위시리스트 탭에서 먼저 추가해 주세요.</div>'}</div>`;
    return h + sheetFoot(p, 'delPlan');
  }

  // 일정 편집창에서 가고 싶은 곳 고르기 / 새로 저장
  function placePicker(t, p, ro) {
    const pd = p.data;
    const places = list('wish', t.id).filter(w => wkind(w) === 'place').sort(byOrder);
    const ready = places.filter(w => w.data.geoKey === placeKey(t, w) && typeof w.data.lat === 'number');
    const gi = new Map(); groupPlaces(ready).groups.forEach((g, i) => g.forEach(w => gi.set(w.id, i + 1)));
    let h = `<div class="fld"><span>📍 가고 싶은 곳에서 고르기</span>`;
    if (places.length) {
      h += `<div class="pickchips">${places.map(w => `<button class="pick ${pd.placeId === w.id ? 'on' : ''}" data-act="pickPlace" data-id="${w.id}" ${ro ? 'disabled' : ''}>${esc(w.data.name)}${gi.has(w.id) ? `<small>묶음${gi.get(w.id)}</small>` : ''}${plansOfPlace(t.id, w.id).filter(x => x.id !== p.id).length ? '<small>✓일정</small>' : ''}</button>`).join('')}</div>`;
    } else h += `<div class="hint">아직 가고 싶은 곳이 없어요.</div>`;
    if (!ro && !pd.placeId && (pd.place || '').trim()) h += `<button class="btn small ghost" data-act="saveAsPlace">＋ 「${esc(pd.place.trim())}」을 가고 싶은 곳에도 저장</button>`;
    return h + `</div>`;
  }

  function tripSheet(t) {
    const td = t.data, ro = !canEdit();
    const n = td.days || 1, end = addDays(td.start, n - 1);
    let h = `<h3>${S.sheet.draft ? '새 여행' : '여행 정보'}</h3>`;
    h += `<div class="row2 r-emoji">${sfInput(t, 'emoji', '이모지', '🌏')}${sfInput(t, 'title', '제목', '예: 도쿄 겨울여행', 'text', 'autofocus')}</div>`;
    h += `<div class="row2"><label class="fld"><span>시작일</span><input type="date" data-sf="start" value="${esc(td.start)}" ${ro ? 'disabled' : ''}></label>
          <label class="fld"><span>종료일</span><input type="date" data-sf="end" value="${esc(end)}" min="${esc(td.start)}" ${ro ? 'disabled' : ''}></label></div>`;
    h += `<div class="hint">${n > 1 ? (n - 1) + '박 ' : ''}${n}일 · 시작일을 바꾸면 일정은 Day 순서대로 함께 옮겨져요.</div>`;
    h += `<label class="fld"><span>도시 (쉼표로 구분)</span><input data-sf="cities" value="${esc((td.cities || []).join(', '))}" placeholder="예: 도쿄, 오사카" ${ro ? 'disabled' : ''}></label>`;
    if ((td.cities || []).length > 1) {
      h += `<div class="fld"><span>날짜별 도시</span><div class="daycities">`;
      for (let i = 0; i < n; i++) {
        h += `<label><small>Day${i + 1} ${fmtMD(addDays(td.start, i))}</small><select data-daycity="${i}" ${ro ? 'disabled' : ''}>${td.cities.map(c => `<option ${c === cityOf(t, i) ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`;
      }
      h += `</div></div>`;
    }
    if (S.sheet.draft) return h + `<div class="sfoot"><button class="btn" data-act="closeSheet">취소</button><button class="btn primary" data-act="commitDraft">만들기</button></div>`;
    return h + `<div class="sfoot"><button class="btn danger" data-act="delTrip" ${ro ? 'disabled' : ''}>여행 삭제</button><button class="btn primary" data-act="closeSheet">닫기</button></div>`;
  }

  function staySheet(s) {
    const t = get(S.view.tripId), sd = s.data, ro = ROflag(), n = t.data.days || 1;
    const opt = (from, to, sel) => { let o = ''; for (let i = from; i <= to; i++) o += `<option value="${i}" ${sel === i ? 'selected' : ''}>Day ${i + 1} · ${fmtMD(addDays(t.data.start, i))}</option>`; return o; };
    let h = `<h3>${S.sheet.draft ? '숙소 추가' : '숙소'}</h3>`;
    h += sfInput(s, 'name', '숙소 이름', '예: 호텔 그레이서리 신주쿠', 'text', 'autofocus');
    h += sfInput(s, 'placeUrl', '구글맵 링크 (선택)', '비워 두면 이름으로 찾아요', 'url');
    h += `<div class="row2"><label class="fld"><span>체크인 날짜</span><select data-sf="inDay" ${ro ? 'disabled' : ''}>${opt(0, n - 2, sd.inDay)}</select></label>
          <label class="fld"><span>체크아웃 날짜</span><select data-sf="outDay" ${ro ? 'disabled' : ''}>${opt(sd.inDay + 1, n - 1, sd.outDay)}</select></label></div>`;
    h += `<div class="row2">${sfInput(s, 'inTime', '체크인 시간', '', 'time')}${sfInput(s, 'outTime', '체크아웃 시간', '', 'time')}</div>`;
    h += sfText(s, 'memo', '메모', '예약번호 등');
    return h + sheetFoot(s, 'delStay');
  }

  function wishSheet(w) {
    const t = get(S.view.tripId), ro = ROflag(), k = wkind(w);
    let h = `<h3>위시</h3>`;
    h += `<div class="seg small three">${Object.entries(WISH).map(([key, v]) => `<button class="${k === key ? 'on' : ''}" data-act="setKind" data-v="${key}" ${ro ? 'disabled' : ''}>${v.icon} ${v.name}</button>`).join('')}</div>`;
    h += sfInput(w, 'name', '이름', '', 'text', 'autofocus');
    if (k === 'place') return h + placeSheetBody(t, w, ro);
    h += sfText(w, 'memo', '메모', '');
    // 장소 연결
    const places = list('wish', t.id).filter(x => wkind(x) === 'place').sort(byOrder);
    const pids = w.data.placeIds || [];
    h += `<div class="fld"><span>${k === 'eat' ? '먹을 수 있는' : '살 수 있는'} 가고 싶은 곳</span>${places.length ? `<div class="linklist">${places.map(x => `<label class="lk-row"><input type="checkbox" data-linkplace="${x.id}" ${pids.includes(x.id) ? 'checked' : ''} ${ro ? 'disabled' : ''}><span>📍 ${esc(x.data.name)}</span></label>`).join('')}</div>` : '<div class="hint">「📍 가고 싶은 곳」 탭에서 장소를 추가하면 여기서 연결할 수 있어요.</div>'}</div>`;
    const ids = w.data.planIds || [];
    let pl = '';
    for (let d = 0; d < (t.data.days || 1); d++) {
      const ps = plansOfDay(t.id, d);
      if (!ps.length) continue;
      pl += `<div class="lgroup">Day ${d + 1} · ${fmtMD(addDays(t.data.start, d))}</div>`;
      pl += ps.map(p => `<label class="lk-row"><input type="checkbox" data-linkplan="${p.id}" ${ids.includes(p.id) ? 'checked' : ''} ${ro ? 'disabled' : ''}><span>${esc(labelT(p.data.time))} ${(CAT[p.data.cat] || CAT.sight).icon} ${esc(p.data.title || '')}</span></label>`).join('');
    }
    h += `<div class="fld"><span>이걸 할 수 있는 일정</span>${pl ? `<div class="linklist">${pl}</div>` : '<div class="hint">일정 탭에서 먼저 일정을 추가해 주세요.</div>'}</div>`;
    return h + sheetFoot(w, 'delWish');
  }

  function placeSheetBody(t, w, ro) {
    const wd = w.data, cities = t.data.cities || [];
    let h = '';
    if (cities.length > 1) h += `<label class="fld"><span>도시</span><select data-sf="city" ${ro ? 'disabled' : ''}>${cities.map(c => `<option ${c === (wd.city || cities[0]) ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`;
    h += sfInput(w, 'placeUrl', '구글맵 링크 (선택)', '정확한 위치가 필요하면 구글맵 공유 링크 붙여넣기', 'url');
    const key = placeKey(t, w);
    const st = wd.geoKey !== key ? '🔎 위치 찾는 중…'
      : typeof wd.lat === 'number' ? `✅ 위치 확인됨${wd.addr ? ' · ' + esc(wd.addr) : ''}`
        : '⚠ 구글 지도에서 위치를 찾지 못했어요. 이름을 더 자세히 쓰거나 구글맵 링크를 붙여넣어 주세요.';
    h += `<div class="hint">${st} · <a href="${esc(placeUrl(t, w))}" target="_blank" rel="noopener">구글맵에서 보기</a></div>`;
    h += sfText(w, 'memo', '메모', '운영시간, 휴무일 등');
    // 여기서 할 위시(사올 것/먹을 것)
    const ws = list('wish', t.id).filter(x => wkind(x) !== 'place').sort((a, b) => wkind(a).localeCompare(wkind(b)) || byOrder(a, b));
    h += `<div class="fld"><span>여기서 할 위시</span>${ws.length ? `<div class="linklist">${ws.map(x => `<label class="lk-row"><input type="checkbox" data-placewish="${x.id}" ${(x.data.placeIds || []).includes(w.id) ? 'checked' : ''} ${ro ? 'disabled' : ''}><span>${WISH[wkind(x)].icon} ${esc(x.data.name)}</span></label>`).join('')}</div>` : '<div class="hint">「사올 것」「먹을 것」 탭에서 추가하면 여기서 연결할 수 있어요.</div>'}</div>`;
    // 일정
    const plans = plansOfPlace(t.id, w.id);
    h += `<div class="fld"><span>일정</span>${plans.length ? `<div class="wplans">${plans.map(planChip).join('')}</div>` : '<div class="hint">아직 일정에 없어요.</div>'}</div>`;
    if (!ro) h += `<button class="btn primary wide-btn" data-act="placeToPlan" data-id="${w.id}">＋ 일정에 추가</button>`;
    return h + `<div class="sfoot">${ro ? '' : `<button class="btn danger" data-act="delWish">삭제</button>`}<button class="btn primary" data-act="closeSheet">닫기</button></div>`;
  }

  function settingsSheet() {
    const n = Object.keys(S.dirty).length;
    const trash = trashList().length;
    return `<h3>설정</h3>
      <div class="kv"><span>마지막 동기화</span><b>${fmtTime(S.lastSync)}</b></div>
      <div class="kv"><span>저장 대기</span><b>${n}개</b></div>
      <div class="kv"><span>연결 상태</span><b>${S.online ? '온라인' : '오프라인 (보기만 가능)'}</b></div>
      <div class="stack">
        <button class="btn primary" data-act="manualSave">💾 지금 저장하고 새로고침</button>
        <button class="btn" data-act="openTrash">🗑 휴지통 (${trash})</button>
        <button class="btn" data-act="lock">🔒 이 기기 잠그기 (PIN 다시 입력)</button>
      </div>
      <div class="hint">지운 항목은 휴지통에 30일 보관돼요. 전체 데이터는 매일 구글 드라이브 「지구조각 백업」 폴더에 60일간 백업돼요.</div>
      <div class="hint">버전 ${VERSION}</div>
      <div class="sfoot"><button class="btn primary" data-act="closeSheet">닫기</button></div>`;
  }

  function trashList() {
    const limit = Date.now() - 30 * 86400000;
    return [...S.store.values()].filter(r => r.deletedAt && r.deletedAt > limit && (!r.parent || !get(r.parent) || isVisible(get(r.parent))))
      .sort((a, b) => b.deletedAt - a.deletedAt);
  }
  function recLabel(r) {
    const d = r.data || {};
    let name = d.title || d.name || '';
    if (r.type === 'plan') name = `${(CAT[d.cat] || CAT.sight).icon} ${labelT(d.time)} ${d.title || ''}`;
    const trip = (r.type === 'plan' || r.type === 'stay' || r.type === 'wish') && get(r.parent);
    return `${name || '(이름 없음)'}${trip ? ` · ${trip.data.title || ''}` : ''}`;
  }
  function trashSheet() {
    const items = trashList();
    let h = `<h3>휴지통</h3><div class="hint">30일이 지나면 완전히 지워져요.</div>`;
    if (!items.length) h += `<div class="empty small">비어 있어요.</div>`;
    h += items.map(r => `<div class="trow"><div><small>${TYPE_NAME[r.type] || r.type} · ${fmtTime(r.deletedAt)}</small><div>${esc(recLabel(r))}</div></div>
      <button class="btn small" data-act="restore" data-id="${r.id}" ${canEdit() ? '' : 'disabled'}>복구</button></div>`).join('');
    return h + `<div class="sfoot"><button class="btn" data-act="openSettings">← 설정</button><button class="btn primary" data-act="closeSheet">닫기</button></div>`;
  }

  // ───────── 충돌 ─────────
  function summarize(a, b) {
    const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    const rows = [];
    for (const k of keys) {
      if (k === 'created') continue;
      if (JSON.stringify((a || {})[k]) === JSON.stringify((b || {})[k])) continue;
      const fmt = v => v === true ? '✔' : v === false ? '✗' : Array.isArray(v) ? (v.length + '개') : (v === undefined || v === '' ? '(비어 있음)' : String(v));
      rows.push(`<tr><th>${FIELD_NAME[k] || k}</th><td>${esc(fmt((b || {})[k]))}</td><td>${esc(fmt((a || {})[k]))}</td></tr>`);
    }
    return rows.join('');
  }
  function showConflict() {
    const m = $('#modal');
    if (!S.conflicts.length) { m.hidden = true; renderStatus(); return; }
    const c = S.conflicts[0];
    const mine = get(c.id), srv = c.server;
    const rows = summarize(mine && mine.data, srv && srv.data);
    m.innerHTML = `<div class="mbox"><h3>⚠️ 다른 기기에서 먼저 바뀌었어요</h3>
      <p>${TYPE_NAME[srv.type] || ''} 「${esc(recLabel(srv))}」${srv.deletedAt ? '<br>다른 기기에서 <b>삭제</b>된 항목이에요.' : ''}</p>
      ${rows ? `<table class="ctable"><tr><th></th><th>다른 기기</th><th>이 기기</th></tr>${rows}</table>` : ''}
      <div class="sfoot"><button class="btn" data-act="cTheirs">다른 기기 것 남기기</button><button class="btn primary" data-act="cMine">이 기기 것 남기기</button></div></div>`;
    m.hidden = false;
    renderStatus();
  }
  function resolveConflict(mine) {
    const c = S.conflicts.shift();
    if (!c) return;
    if (mine) {
      const r = get(c.id); if (r) { r.version = c.server.version; r.deletedAt = 0; }
      S.force[c.id] = true;
      persist();
      send(c.id);
    } else {
      S.store.set(c.id, c.server);
      delete S.dirty[c.id]; S.seq[c.id] = (S.seq[c.id] || 0) + 1;
      persist();
    }
    showConflict(); render();
  }

  // ───────── PIN 화면 ─────────
  function renderPin(msg) {
    $('#app').hidden = true;
    const p = $('#pin'); p.hidden = false;
    p.innerHTML = `<div class="pinbox"><div class="logo">🌏</div><h1>지구조각</h1>
      ${API_READY ? `<form data-act-submit="pin"><input name="pin" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" placeholder="PIN 6자리" autofocus><button class="btn primary">열기</button></form>`
        : `<p>config.js 파일에 서버 주소가 아직 없어요.</p>`}
      <p class="pmsg">${esc(msg || '')}</p></div>`;
    const i = p.querySelector('input'); if (i) i.focus();
  }
  function authFail(err) {
    if (err === 'locked' && ls.get(K.pin, '') && $('#pin').hidden) {
      // 누군가 PIN을 여러 번 틀려 잠긴 경우: 이 기기의 PIN은 지우지 않고 잠시 오프라인처럼 동작
      setOnline(false); toast('PIN 입력이 너무 많이 틀려 30분간 잠겼어요'); return;
    }
    ls.del(K.pin);
    renderPin(err === 'locked' ? 'PIN을 너무 많이 틀렸어요. 30분 뒤에 다시 시도해 주세요.' : err === 'no_pin' ? '구글 시트 settings 탭에 PIN이 아직 없어요.' : 'PIN이 맞지 않아요.');
  }
  async function submitPin(v) {
    v = String(v || '').trim();
    if (!/^\d{6}$/.test(v)) { renderPin('6자리 숫자를 입력해 주세요.'); return; }
    ls.set(K.pin, v);
    try {
      const j = await api('ping');
      if (j.ok) { S.online = true; render(); pull(); }
    } catch (e) {
      if (!e.auth) { ls.del(K.pin); renderPin('서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'); }
    }
  }

  // ───────── 동작 ─────────
  function curTrip() { return S.view.tripId && get(S.view.tripId); }
  function goDay(d, dir) {
    const t = curTrip(); if (!t) return;
    const n = t.data.days || 1;
    if (d < 0 || d >= n || d === S.view.day) return;
    S.slide = dir ? (dir > 0 ? 'slide-l' : 'slide-r') : '';
    S.view.day = d; S.dayByTrip[t.id] = d;
    render();
    const chip = document.querySelector('#chips .chip.on');
    if (chip) chip.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }
  function siblings(r) { return list(r.type, r.parent).sort(byOrder); }
  function nextOrder(type, parent) { const s = list(type, parent); return s.length ? Math.max(...s.map(x => x.data.order ?? 0)) + 1 : 0; }

  const A = {
    tab(el) { S.view.tab = el.dataset.tab; S.view.tripId = null; S.edit = false; render(); window.scrollTo(0, 0); },
    back() { const t = curTrip(); S.view.tripId = null; S.view.tab = t && t.data.done ? 'archive' : 'trips'; render(); },
    openTrip(el) {
      const t = get(el.dataset.id); S.view.tripId = t.id; S.view.sub = 'plan';
      if (S.dayByTrip[t.id] != null) S.view.day = S.dayByTrip[t.id];
      else { const k = diffDays(t.data.start, today()); S.view.day = k >= 0 && k < t.data.days ? k : 0; }
      render(); window.scrollTo(0, 0);
    },
    sub(el) { S.view.sub = el.dataset.v; render(); },
    day(el) { const v = +el.dataset.v; goDay(v, v - S.view.day); },
    dayStep(el) { goDay(S.view.day + +el.dataset.v, +el.dataset.v); },
    wishKind(el) { S.view.wishKind = el.dataset.v; render(); },
    newTrip() {
      openSheet({ kind: 'trip', draft: { data: { title: '', emoji: '🌏', start: today(), days: 3, cities: [], dayCities: [], done: false } } });
    },
    editTrip() { openSheet({ kind: 'trip', id: S.view.tripId }); },
    doneTrip() {
      if (!confirm('여행을 완료하고 아카이브에 보관할까요?')) return;
      update(S.view.tripId, { done: true }, 0); S.view.tripId = null; S.view.tab = 'archive'; render(); toast('아카이브에 보관했어요');
    },
    reopenTrip() { update(S.view.tripId, { done: false }, 0); S.view.tab = 'trips'; render(); toast('다시 열었어요'); },
    delTrip() {
      if (!confirm('이 여행을 삭제할까요? 휴지통에서 30일 동안 복구할 수 있어요.')) return;
      removeRec(S.sheet.id); S.sheet = null; S.view.tripId = null; render(); toast('휴지통으로 옮겼어요');
    },
    newPlan() { openSheet({ kind: 'plan', draft: { data: { day: S.view.day, cat: 'sight', time: '', endTime: '', title: '', memo: '' }, wishIds: [] } }); },
    newAt(el) {
      const t = curTrip(); if (!t || t.data.done || !canEdit()) return;
      const hr = +el.dataset.v;
      openSheet({ kind: 'plan', focus: el.dataset.focus || 'title', draft: { data: { day: S.view.day, cat: 'sight', time: pad(hr) + ':00', endTime: '', title: '', memo: '', order: 0 }, wishIds: [] } });
    },
    pickPlace(el) {
      const w = get(el.dataset.id), tgt = sheetTarget(); if (!w || !tgt) return;
      if (tgt.data.placeId === w.id) { sheetSet('placeId', '', 300); }
      else {
        sheetSet('placeId', w.id, 300);
        sheetSet('place', w.data.name, 300);
        sheetSet('placeUrl', w.data.placeUrl || '', 300);
        if (!(tgt.data.title || '').trim()) sheetSet('title', w.data.name, 300);
      }
      renderSheet(); render();
    },
    saveAsPlace() {
      const tgt = sheetTarget(), t = curTrip(); if (!tgt || !t) return;
      const name = (tgt.data.place || '').trim(); if (!name) return;
      const w = create('wish', t.id, { name, kind: 'place', memo: '', done: false, planIds: [], placeUrl: tgt.data.placeUrl || '', city: cityOf(t, tgt.data.day || 0), order: nextOrder('wish', t.id) });
      if (w) { sheetSet('placeId', w.id, 300); toast('가고 싶은 곳에 저장했어요'); }
      renderSheet(); render();
    },
    tglEarly() { const t = curTrip(); const n = plansOfDay(t.id, S.view.day).filter(p => { const h = hourOf(p); return h !== null && h < 6; }).length; S.early = !(S.early ?? n > 0); render(); },
    tglLate() { const t = curTrip(); const n = plansOfDay(t.id, S.view.day).filter(p => hourOf(p) >= 24).length; S.late = !(S.late ?? n > 0); render(); },
    placeToPlan(el, ev) {
      if (ev) ev.stopPropagation();
      const w = get(el.dataset.id), t = curTrip(); if (!w || !t) return;
      S.view.sub = 'plan';
      const day = Math.min(S.view.day, (t.data.days || 1) - 1);
      openSheet({ kind: 'plan', focus: 'time', draft: { data: { day, cat: 'sight', time: '', endTime: '', title: w.data.name, place: w.data.name, placeUrl: w.data.placeUrl || '', memo: '', placeId: w.id }, wishIds: [] } });
      render();
    },
    openPlan(el, ev) { if (ev && ev.target.closest('a')) return; openSheet({ kind: 'plan', id: el.dataset.id }); },
    delPlan() {
      const id = S.sheet.id;
      for (const w of list('wish', S.view.tripId)) if ((w.data.planIds || []).includes(id)) update(w.id, { planIds: w.data.planIds.filter(x => x !== id) }, 0);
      removeRec(id); S.sheet = null; render(); toast('휴지통으로 옮겼어요');
    },
    setCat(el) { sheetSet('cat', el.dataset.v, 0); renderSheet(); },
    toggleWish(el, ev) { ev.stopPropagation(); const id = el.dataset.id; S.expanded.has(id) ? S.expanded.delete(id) : S.expanded.add(id); render(); },
    newStay() {
      const t = curTrip(); const n = t.data.days || 1;
      if (n < 2) { toast('숙소는 2일 이상 여행에서 추가할 수 있어요'); return; }
      const inDay = Math.min(S.view.day, n - 2);
      openSheet({ kind: 'stay', draft: { data: { name: '', placeUrl: '', inDay, outDay: inDay + 1, inTime: '', outTime: '', memo: '' } } });
    },
    openStay(el, ev) { if (ev && ev.target.closest('a')) return; openSheet({ kind: 'stay', id: el.dataset.id }); },
    delStay() { removeRec(S.sheet.id); S.sheet = null; render(); toast('휴지통으로 옮겼어요'); },
    openWish(el) { openSheet({ kind: 'wish', id: el.dataset.id }); },
    setKind(el) { sheetSet('kind', el.dataset.v, 0); S.view.wishKind = el.dataset.v; renderSheet(); render(); },
    delWish() { removeRec(S.sheet.id); S.sheet = null; render(); toast('휴지통으로 옮겼어요'); },
    gotoPlan(el, ev) {
      ev.stopPropagation();
      const p = get(el.dataset.id); if (!p) return;
      S.view.sub = 'plan'; S.view.day = p.data.day || 0; S.dayByTrip[S.view.tripId] = S.view.day; render();
    },
    commitDraft() {
      const s = S.sheet, d = s.draft.data;
      if (s.kind === 'trip') {
        if (!d.start) { toast('시작일을 골라 주세요'); return; }
        const t = create('trip', '', d);
        if (t) { S.sheet = null; S.view.tripId = t.id; S.view.sub = 'plan'; S.view.day = 0; render(); }
        return;
      }
      const tripId = S.view.tripId;
      if (s.kind === 'plan') {
        const p = create('plan', tripId, d);
        if (p) for (const wid of s.draft.wishIds || []) { const w = get(wid); if (w) update(wid, { planIds: [...(w.data.planIds || []), p.id] }, 0); }
      } else if (s.kind === 'stay') {
        create('stay', tripId, d);
      }
      S.sheet = null; render();
    },
    closeSheet() { closeSheet(); },
    openSettings() { openSheet({ kind: 'settings' }); },
    openTrash() { openSheet({ kind: 'trash' }); },
    restore(el) { restoreRec(el.dataset.id).then(() => renderSheet()); },
    async manualSave(el) {
      if (el) { el.disabled = true; }
      await flushAll(); await pull();
      if (el) el.disabled = false;
      const n = Object.keys(S.dirty).length;
      toast(!S.online ? '연결이 안 돼서 저장하지 못했어요' : n ? `${n}개가 아직 저장 중이에요` : '모두 저장했어요 ✓');
      renderSheet();
    },
    lock() { if (Object.keys(S.dirty).length && !confirm('아직 저장 중인 내용이 있어요. 그래도 잠글까요?')) return; ls.del(K.pin); S.sheet = null; render(); },
    toggleEdit() { S.edit = !S.edit; render(); },
    async uncheckAll() {
      if (!confirm('체크리스트의 모든 체크를 해제할까요?')) return;
      await flushAll();
      try {
        const j = await api('uncheckAll');
        if (j.ok) { for (const r of j.records) S.store.set(r.id, r); persist(); render(); toast('전체 해제했어요'); }
      } catch (e) { toast('연결이 안 돼서 해제하지 못했어요'); }
    },
    collapse(el) { const id = el.dataset.id; S.opened[id] = !S.opened[id]; ls.set(K.opened, S.opened); render(); },
    addCitem(el) { const r = create('citem', el.dataset.id, { name: '', checked: false, order: nextOrder('citem', el.dataset.id) }); render(); focusRec(r); },
    addCgroup(el) { const r = create('cgroup', el.dataset.id, { name: '새 소분류', order: nextOrder('cgroup', el.dataset.id) }); render(); focusRec(r); },
    addCbig() { const r = create('cbig', '', { name: '새 대분류', order: nextOrder('cbig', '') }); render(); focusRec(r); },
    move(el) {
      const r = get(el.dataset.id), sib = siblings(r), i = sib.indexOf(r), j = i + +el.dataset.v;
      if (j < 0 || j >= sib.length) return;
      // 순서를 0,1,2…로 다시 매긴 뒤 두 개를 바꿈
      sib.forEach((x, k) => { if ((x.data.order ?? -1) !== k) update(x.id, { order: k }, 300); });
      update(sib[i].id, { order: j }, 300); update(sib[j].id, { order: i }, 300);
      render();
    },
    delRec(el) {
      const r = get(el.dataset.id);
      const kids = r.type === 'citem' ? 0 : list(r.type === 'cbig' ? 'cgroup' : 'citem', r.id).length;
      if (!confirm(`「${r.data.name || '이름 없음'}」${kids ? `과 안의 ${kids}개 항목을` : '을'} 삭제할까요? 휴지통에서 30일 동안 복구할 수 있어요.`)) return;
      removeRec(r.id); render();
    },
    cMine() { $('#modal').hidden = true; resolveConflict(true); },
    cTheirs() { $('#modal').hidden = true; resolveConflict(false); }
  };

  function focusRec(r) {
    if (!r) return;
    const i = document.querySelector(`input[data-id="${r.id}"][data-f="name"]`);
    if (i) { i.focus(); i.select(); }
  }

  // 편집창 필드 변경
  function sheetSet(f, v, delay) {
    const s = S.sheet; if (!s) return;
    if (s.id) update(s.id, { [f]: v }, delay);
    else s.draft.data[f] = v;
  }

  function sheetChange(el) {
    const s = S.sheet; if (!s) return;
    const tgt = sheetTarget();
    if (el.dataset.linkwish) {
      const w = get(el.dataset.linkwish);
      if (s.draft) {
        const set = new Set(s.draft.wishIds || []); el.checked ? set.add(w.id) : set.delete(w.id); s.draft.wishIds = [...set];
      } else {
        const ids = new Set(w.data.planIds || []); el.checked ? ids.add(s.id) : ids.delete(s.id);
        update(w.id, { planIds: [...ids] }, 300);
      }
      requestRender(); return;
    }
    if (el.dataset.nextday) {
      const cur = tgt.data.time || '';
      const base = cur ? pad(+cur.slice(0, 2) % 24) + cur.slice(2) : '';
      if (el.checked && base && +base.slice(0, 2) > 5) { el.checked = false; toast('다음날 새벽은 0시~5시만 고를 수 있어요'); return; }
      sheetSet('time', base && el.checked ? pad(+base.slice(0, 2) + 24) + base.slice(2) : base, 300);
      requestRender(); return;
    }
    if (el.dataset.linkplace) {
      const ids = new Set(tgt.data.placeIds || []); el.checked ? ids.add(el.dataset.linkplace) : ids.delete(el.dataset.linkplace);
      sheetSet('placeIds', [...ids], 300); requestRender(); return;
    }
    if (el.dataset.placewish) {
      const x = get(el.dataset.placewish); const ids = new Set(x.data.placeIds || []);
      el.checked ? ids.add(s.id) : ids.delete(s.id);
      update(x.id, { placeIds: [...ids] }, 300); requestRender(); return;
    }
    if (el.dataset.linkplan) {
      const ids = new Set(tgt.data.planIds || []); el.checked ? ids.add(el.dataset.linkplan) : ids.delete(el.dataset.linkplan);
      sheetSet('planIds', [...ids], 300); requestRender(); return;
    }
    if (el.dataset.daycity != null) {
      const dc = (tgt.data.dayCities || []).slice(); dc[+el.dataset.daycity] = el.value;
      sheetSet('dayCities', dc, 300); requestRender(); return;
    }
    const f = el.dataset.sf, v = el.value;
    if (s.kind === 'trip') {
      const td = tgt.data;
      if (f === 'start') { if (v) sheetSet('start', v, 300); requestRender(); return; }
      if (f === 'end') {
        const nd = diffDays(td.start, v) + 1;
        if (!v || nd < 1) { toast('종료일은 시작일보다 빠를 수 없어요'); requestRender(); return; }
        if (s.id && nd < (td.days || 1)) {
          const plans = list('plan', s.id).filter(p => (p.data.day || 0) >= nd).length;
          const stays = list('stay', s.id).filter(x => x.data.outDay >= nd).length;
          if (plans || stays) {
            toast(`줄어드는 날짜에 일정 ${plans}개${stays ? `, 숙소 ${stays}개` : ''}가 있어요. 먼저 비워 주세요.`);
            requestRender(); return;
          }
        }
        const dc = (td.dayCities || []).slice(0, nd);
        const last = dc.length ? dc[dc.length - 1] : (td.cities || [])[0] || '';
        while (dc.length < nd) dc.push(last);
        if (s.id) update(s.id, { days: nd, dayCities: dc }, 300); else { td.days = nd; td.dayCities = dc; }
        requestRender(); return;
      }
      if (f === 'cities') {
        const cities = v.split(/[,，]/).map(x => x.trim()).filter(Boolean);
        const n = td.days || 1;
        const dc = Array.from({ length: n }, (_, i) => cities.includes((td.dayCities || [])[i]) ? td.dayCities[i] : (cities[0] || ''));
        if (s.id) update(s.id, { cities, dayCities: dc }, 300); else { td.cities = cities; td.dayCities = dc; }
        requestRender(); return;
      }
    }
    if (s.kind === 'plan' && f === 'time') {
      const nx = el.closest('.fld').querySelector('[data-nextday]');
      let t2 = v;
      if (v && nx && nx.checked) {
        if (+v.slice(0, 2) <= 5) t2 = pad(+v.slice(0, 2) + 24) + v.slice(2);
        else { nx.checked = false; toast('다음날 새벽은 0시~5시만 고를 수 있어요'); }
      }
      sheetSet('time', t2, 300); sheetSet('order', v ? +v.slice(3, 5) : 0, 300); requestRender(); return;
    }
    if (s.kind === 'plan' && f === 'day') { sheetSet('day', +v, 300); S.view.day = +v; render(); requestRender(); return; }
    if (s.kind === 'stay' && (f === 'inDay' || f === 'outDay')) {
      const n = +v;
      if (f === 'inDay') { sheetSet('inDay', n, 300); if (sheetTarget().data.outDay <= n) sheetSet('outDay', n + 1, 300); }
      else sheetSet('outDay', n, 300);
      requestRender(); return;
    }
    // 일반 필드(시간 등)는 input 이벤트에서 이미 저장됨 → 화면만 갱신
    sheetSet(f, v, 300);
    requestRender();
  }

  // ───────── 이벤트 연결 ─────────
  const TEXTY = el => el.matches('input:not([type=checkbox]):not([type=date]):not([type=time]),textarea');
  document.addEventListener('click', e => {
    if (e.target.closest('.handle')) return;
    const el = e.target.closest('[data-act]');
    if (!el) return;
    if (el.tagName === 'FORM') return;
    const fn = A[el.dataset.act];
    if (fn) { if (el.tagName === 'BUTTON') e.preventDefault(); fn(el, e); }
  });
  document.addEventListener('input', e => {
    const el = e.target;
    if (!TEXTY(el) || el.dataset.time) return;
    if (el.dataset.f && el.dataset.id) update(el.dataset.id, { [el.dataset.f]: el.value });
    else if (el.dataset.sf && !['end', 'start', 'cities'].includes(el.dataset.sf)) sheetSet(el.dataset.sf, el.value);
  });
  document.addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.time) {
      const n = normTime(el.value);
      if (n === null) { toast('시간은 1430 또는 14:30처럼 입력해 주세요'); el.value = el.dataset.prev || ''; return; }
      el.value = n; el.dataset.prev = n;
    }
    if (el.dataset.f && el.dataset.id) {
      const v = el.type === 'checkbox' ? el.checked : el.value;
      update(el.dataset.id, { [el.dataset.f]: v }, el.type === 'checkbox' ? 300 : 1000);
      if (el.type === 'checkbox') render(); else requestRender();
      return;
    }
    if (el.closest('#sheet') && (el.dataset.sf || el.dataset.linkwish || el.dataset.linkplan || el.dataset.linkplace || el.dataset.placewish || el.dataset.nextday || el.dataset.daycity != null)) { sheetChange(el); return; }
    if (el.dataset.actChange === 'dayCity') {
      const t = curTrip(); const dc = (t.data.dayCities || []).slice(); dc[S.view.day] = el.value;
      update(t.id, { dayCities: dc }, 300); render();
    }
  });
  document.addEventListener('submit', e => {
    const f = e.target; e.preventDefault();
    if (f.dataset.actSubmit === 'pin') submitPin(f.pin.value);
    if (f.dataset.actSubmit === 'addWish') {
      const name = f.name.value.trim(); if (!name) return;
      const t = curTrip();
      create('wish', S.view.tripId, Object.assign({ name, kind: S.view.wishKind, memo: '', done: false, planIds: [], order: nextOrder('wish', S.view.tripId) },
        S.view.wishKind === 'place' ? { city: cityOf(t, S.view.day) } : {}));
      render();
      const i = document.querySelector('form[data-act-submit="addWish"] input'); if (i) i.focus();
    }
  });
  $('#sheetbg').addEventListener('click', () => closeSheet());

  // 일정 끌어서 옮기기 (⠿ 손잡이)
  let drag = null;
  function dropTarget(y) {
    const rows = [...document.querySelectorAll('#tgrid .trow')];
    let row = rows.find(r => { const b = r.getBoundingClientRect(); return y >= b.top && y < b.bottom; });
    if (!row && rows.length) row = y < rows[0].getBoundingClientRect().top ? rows[0] : rows[rows.length - 1];
    if (!row) return null;
    const cell = row.querySelector('.tcell');
    const cards = [...cell.querySelectorAll(':scope > .pwrap')].filter(c => c.dataset.pid !== drag.id);
    let idx = cards.findIndex(c => { const b = c.getBoundingClientRect(); return y < b.top + b.height / 2; });
    if (idx < 0) idx = cards.length;
    return { row, cell, cards, idx, hour: row.dataset.hour === '' ? null : +row.dataset.hour };
  }
  document.addEventListener('pointerdown', e => {
    const hd = e.target.closest('.handle');
    if (!hd || !canEdit()) return;
    const wrap = hd.closest('.pwrap'); if (!wrap) return;
    e.preventDefault();
    const b = wrap.getBoundingClientRect();
    const ghost = wrap.cloneNode(true);
    ghost.classList.add('ghost'); ghost.style.width = b.width + 'px'; ghost.style.left = b.left + 'px'; ghost.style.top = b.top + 'px';
    document.body.appendChild(ghost);
    wrap.classList.add('dragging');
    const ind = document.createElement('div'); ind.className = 'dropline';
    drag = { id: hd.dataset.drag, wrap, ghost, ind, offY: e.clientY - b.top, y: e.clientY, moved: false };
    try { hd.setPointerCapture(e.pointerId); } catch (err) { }
    drag.timer = setInterval(() => { // 화면 끝에 가까우면 자동 스크롤
      if (!drag) return;
      if (drag.y < 90) window.scrollBy(0, -14); else if (drag.y > window.innerHeight - 110) window.scrollBy(0, 14);
      placeIndicator();
    }, 30);
  });
  function placeIndicator() {
    const tg = dropTarget(drag.y); if (!tg) return;
    drag.tg = tg;
    const ref = tg.cards[tg.idx];
    if (ref) tg.cell.insertBefore(drag.ind, ref); else tg.cell.appendChild(drag.ind);
    document.querySelectorAll('.trow.over').forEach(r => r !== tg.row && r.classList.remove('over'));
    tg.row.classList.add('over');
  }
  document.addEventListener('pointermove', e => {
    if (!drag) return;
    e.preventDefault();
    drag.y = e.clientY; drag.moved = true;
    drag.ghost.style.top = (e.clientY - drag.offY) + 'px';
    placeIndicator();
  }, { passive: false });
  function endDrag(apply) {
    if (!drag) return;
    const d = drag; drag = null;
    clearInterval(d.timer);
    d.ghost.remove(); d.ind.remove(); d.wrap.classList.remove('dragging');
    document.querySelectorAll('.trow.over').forEach(r => r.classList.remove('over'));
    if (apply && d.moved && d.tg) dropPlan(d.id, d.tg.hour, d.tg.idx);
    else render();
  }
  document.addEventListener('pointerup', () => endDrag(true));
  document.addEventListener('pointercancel', () => endDrag(false));
  function dropPlan(id, hour, idx) {
    const t = curTrip(), p = get(id); if (!t || !p) return;
    const same = plansOfDay(t.id, S.view.day).filter(x => x.id !== id && hourOf(x) === hour);
    const prev = same[idx - 1], next = same[idx];
    let order;
    if (prev && next) order = (okey(prev) + okey(next)) / 2;
    else if (prev) order = okey(prev) + 1;
    else if (next) order = okey(next) - 1;
    else order = hour === null ? 0 : (p.data.time ? +p.data.time.slice(3, 5) : 0);
    const patch = { order };
    const oldH = hourOf(p);
    if (hour === null) { patch.time = ''; patch.endTime = ''; }
    else if (oldH !== hour) {
      const mm = p.data.time ? p.data.time.slice(3, 5) : '00';
      patch.time = pad(hour) + ':' + mm;
      if (p.data.endTime && oldH !== null) { // 종료 시간도 같은 만큼 옮김
        const e = (+p.data.endTime.slice(0, 2) + hour - oldH) * 60 + +p.data.endTime.slice(3, 5);
        const e2 = ((e % 1440) + 1440) % 1440;
        patch.endTime = pad(Math.floor(e2 / 60)) + ':' + pad(e2 % 60);
      }
    }
    update(id, patch, 300);
    render();
  }

  // 날짜 좌우 넘기기 (손가락 / 트랙패드 / 키보드)
  let tx = 0, ty = 0, tOk = false;
  document.addEventListener('touchstart', e => {
    const p = e.target.closest('#dayPanel');
    tOk = !!p && !e.target.closest('input,textarea,select,.handle') && !drag;
    if (tOk) { tx = e.touches[0].clientX; ty = e.touches[0].clientY; }
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (!tOk) return; tOk = false;
    const dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) goDay(S.view.day + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1);
  }, { passive: true });
  let wx = 0, wLock = 0;
  document.addEventListener('wheel', e => {
    if (!e.target.closest('#dayPanel') || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    if (Date.now() < wLock) return;
    wx += e.deltaX;
    if (Math.abs(wx) > 90) { const s = wx > 0 ? 1 : -1; wx = 0; wLock = Date.now() + 600; goDay(S.view.day + s, s); }
  }, { passive: true });
  document.addEventListener('keydown', e => {
    if (S.sheet || !S.view.tripId || S.view.sub !== 'plan' || e.target.closest('input,textarea,select')) return;
    if (e.key === 'ArrowLeft') goDay(S.view.day - 1, -1);
    if (e.key === 'ArrowRight') goDay(S.view.day + 1, 1);
  });

  // 연결 상태와 주기적 동기화
  window.addEventListener('online', () => pull());
  window.addEventListener('offline', () => setOnline(false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pull();
    else { persistNow(); retryDirty(); }
  });
  window.addEventListener('pagehide', persistNow);
  window.addEventListener('beforeunload', e => {
    persistNow();
    if (Object.keys(S.dirty).length && S.online) { e.preventDefault(); e.returnValue = ''; }
  });
  setInterval(() => { if (document.visibilityState === 'visible') pull(); }, 15000);
  window.matchMedia('(min-width: 860px)').addEventListener('change', () => render());

  // 시작
  loadLocal();
  for (const id of Object.keys(S.dirty)) S.seq[id] = 1;
  render();
  pull();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => { });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded || Object.keys(S.dirty).length) return;
      reloaded = true; persistNow(); location.reload();
    });
  }
  window.__jigu = S; // 테스트용
})();
