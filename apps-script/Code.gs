/**
 * 지구조각 — 데이터 서버 (Google Apps Script)
 *
 * 이 스크립트는 구글 시트에 붙어(컨테이너 바인딩) 동작합니다.
 *  - records  : 모든 데이터(여행, 일정, 숙소, 위시, 체크리스트)를 한 줄에 하나씩 저장
 *  - log      : 모든 저장·삭제·복구 기록 (이전 값과 새 값을 함께 남김)
 *  - settings : PIN 등 설정
 *
 * 처음 한 번 setup() 을 실행하세요.
 */

var SHEET_RECORDS = 'records';
var SHEET_LOG = 'log';
var SHEET_SETTINGS = 'settings';
var BACKUP_FOLDER_NAME = '지구조각 백업';
var BACKUP_KEEP_DAYS = 60;
var TRASH_KEEP_DAYS = 30;
var MAX_PIN_FAILS = 10;      // 이 횟수만큼 PIN이 틀리면
var PIN_LOCK_SECONDS = 1800; // 30분 동안 잠금

var COL = { id: 0, type: 1, parent: 2, data: 3, version: 4, updatedAt: 5, deletedAt: 6 };
var RECORD_HEADERS = ['id', 'type', 'parent', 'data', 'version', 'updatedAt', 'deletedAt'];

// ───────────────────────── 웹 요청 처리 ─────────────────────────

function doGet() {
  return ContentService.createTextOutput('지구조각 서버가 작동 중입니다.');
}

function doPost(e) {
  var res;
  try {
    var req = JSON.parse(e.postData.contents);
    res = handle_(req);
  } catch (err) {
    res = { ok: false, error: 'server', message: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(req) {
  var auth = checkPin_(req.pin);
  if (!auth.ok) return auth;

  switch (req.action) {
    case 'ping':
      return { ok: true, serverTime: Date.now() };
    case 'pull':
      return pull_(Number(req.since) || 0);
    case 'save':
      return withLock_(function () { return save_(req.record, Number(req.baseVersion) || 0, !!req.force); });
    case 'remove':
      return withLock_(function () { return remove_(req.id, Number(req.baseVersion) || 0, !!req.force); });
    case 'restore':
      return withLock_(function () { return restore_(req.id); });
    case 'uncheckAll':
      return withLock_(function () { return uncheckAll_(); });
    case 'geo':
      return geo_(String(req.query || ''), String(req.url || ''));
    case 'walk':
      return walk_(req.pairs || []);
    default:
      return { ok: false, error: 'bad_action' };
  }
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ───────────────────────── PIN ─────────────────────────

function getSetting_(key) {
  var sh = ss_().getSheetByName(SHEET_SETTINGS);
  var rows = sh.getDataRange().getValues();
  for (var i = 0; i < rows.length; i++) if (rows[i][0] === key) return rows[i][1];
  return '';
}

function setSetting_(key, value) {
  var sh = ss_().getSheetByName(SHEET_SETTINGS);
  var rows = sh.getDataRange().getValues();
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][0] === key) { sh.getRange(i + 1, 2).setValue(value); return; }
  }
  sh.appendRow([key, value]);
}

function normalizePin_(v) {
  if (v === null || v === undefined) return '';
  var s = String(v).trim();
  if (/^\d+$/.test(s) && s.length < 6) s = ('000000' + s).slice(-6); // 숫자로 저장돼 앞자리 0이 사라진 경우
  return s;
}

function checkPin_(pin) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('pinFails') || 0);
  if (fails >= MAX_PIN_FAILS) return { ok: false, error: 'locked' };

  var real = normalizePin_(getSetting_('PIN'));
  if (!real) return { ok: false, error: 'no_pin' };
  if (normalizePin_(pin) !== real) {
    cache.put('pinFails', String(fails + 1), PIN_LOCK_SECONDS);
    return { ok: false, error: 'bad_pin' };
  }
  if (fails) cache.remove('pinFails');
  return { ok: true };
}

// ───────────────────────── 레코드 읽기/쓰기 ─────────────────────────

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function recordsSheet_() {
  return ss_().getSheetByName(SHEET_RECORDS);
}

function readAll_() {
  var sh = recordsSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, RECORD_HEADERS.length).getValues();
}

function rowToRecord_(row) {
  var data;
  try { data = JSON.parse(row[COL.data] || '{}'); } catch (e) { data = {}; }
  return {
    id: String(row[COL.id]),
    type: String(row[COL.type]),
    parent: String(row[COL.parent] || ''),
    data: data,
    version: Number(row[COL.version]) || 0,
    updatedAt: Number(row[COL.updatedAt]) || 0,
    deletedAt: Number(row[COL.deletedAt]) || 0
  };
}

function findRow_(rows, id) {
  for (var i = 0; i < rows.length; i++) if (String(rows[i][COL.id]) === id) return i;
  return -1;
}

function writeRow_(index, rec) {
  // index: rows 배열 기준 (0 = 시트 2행). -1이면 새 줄 추가
  var values = [rec.id, rec.type, rec.parent || '', JSON.stringify(rec.data || {}), rec.version, rec.updatedAt, rec.deletedAt || ''];
  var sh = recordsSheet_();
  if (index < 0) sh.appendRow(values);
  else sh.getRange(index + 2, 1, 1, values.length).setValues([values]);
}

function log_(action, before, after) {
  var sh = ss_().getSheetByName(SHEET_LOG);
  var rec = after || before;
  sh.appendRow([
    new Date(),
    action,
    rec ? rec.id : '',
    rec ? rec.type : '',
    before ? JSON.stringify(before) : '',
    after ? JSON.stringify(after) : ''
  ]);
}

function pull_(since) {
  var now = Date.now();
  var rows = readAll_();
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var u = Number(rows[i][COL.updatedAt]) || 0;
    if (u >= since) out.push(rowToRecord_(rows[i]));
  }
  return { ok: true, serverTime: now, records: out };
}

function save_(input, baseVersion, force) {
  if (!input || !input.id || !input.type) return { ok: false, error: 'bad_record' };
  var rows = readAll_();
  var idx = findRow_(rows, String(input.id));
  var before = idx >= 0 ? rowToRecord_(rows[idx]) : null;

  if (before && !force) {
    if (before.version !== baseVersion || before.deletedAt) {
      return { ok: false, error: 'conflict', server: before };
    }
  }

  var rec = {
    id: String(input.id),
    type: String(input.type),
    parent: String(input.parent || ''),
    data: input.data || {},
    version: (before ? before.version : 0) + 1,
    updatedAt: Date.now(),
    deletedAt: 0
  };
  writeRow_(idx, rec);
  log_(before ? (before.deletedAt ? 'save(restore)' : 'save') : 'create', before, rec);
  return { ok: true, record: rec };
}

function remove_(id, baseVersion, force) {
  var rows = readAll_();
  var idx = findRow_(rows, String(id));
  if (idx < 0) return { ok: true, record: null };
  var before = rowToRecord_(rows[idx]);
  if (before.deletedAt) return { ok: true, record: before };
  if (!force && before.version !== baseVersion) return { ok: false, error: 'conflict', server: before };

  var rec = JSON.parse(JSON.stringify(before));
  rec.version = before.version + 1;
  rec.updatedAt = Date.now();
  rec.deletedAt = Date.now();
  writeRow_(idx, rec);
  log_('delete', before, rec);
  return { ok: true, record: rec };
}

function restore_(id) {
  var rows = readAll_();
  var idx = findRow_(rows, String(id));
  if (idx < 0) return { ok: false, error: 'not_found' };
  var before = rowToRecord_(rows[idx]);
  var rec = JSON.parse(JSON.stringify(before));
  rec.version = before.version + 1;
  rec.updatedAt = Date.now();
  rec.deletedAt = 0;
  writeRow_(idx, rec);
  log_('restore', before, rec);
  return { ok: true, record: rec };
}

function uncheckAll_() {
  var rows = readAll_();
  var changed = [];
  var now = Date.now();
  for (var i = 0; i < rows.length; i++) {
    var r = rowToRecord_(rows[i]);
    if (r.type !== 'citem' || r.deletedAt || !r.data.checked) continue;
    var before = JSON.parse(JSON.stringify(r));
    r.data.checked = false;
    r.version += 1;
    r.updatedAt = now;
    writeRow_(i, r);
    log_('uncheckAll', before, r);
    changed.push(r);
  }
  return { ok: true, records: changed };
}

// ───────────────────────── 지도: 위치 찾기 · 도보 시간 ─────────────────────────
// Apps Script 기본 지도 기능(Maps 서비스)을 사용 — API 키·결제 등록 필요 없음

function parseCoords_(url) {
  var m = url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);           // 장소 핀 좌표
  if (!m) m = url.match(/[?&](?:q|query|ll|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
  if (!m) m = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);           // 지도 화면 중심
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
}

function expandUrl_(url) {
  // maps.app.goo.gl 같은 짧은 링크를 실제 주소로 펼침
  for (var i = 0; i < 4; i++) {
    if (parseCoords_(url) || !/goo\.gl|g\.co|maps\.app/.test(url)) break;
    var res = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true });
    var h = res.getHeaders();
    var loc = h.Location || h.location;
    if (!loc) break;
    url = loc;
  }
  return url;
}

function geocode_(q) {
  if (!q) return null;
  var r = Maps.newGeocoder().setLanguage('ko').geocode(q);
  if (r && r.status === 'OK' && r.results && r.results.length) {
    var loc = r.results[0].geometry.location;
    return { lat: loc.lat, lng: loc.lng, addr: r.results[0].formatted_address || '' };
  }
  return null;
}

function geo_(query, url) {
  try {
    if (url) {
      var full = expandUrl_(url);
      var c = parseCoords_(full);
      if (c) return { ok: true, lat: c.lat, lng: c.lng, addr: '', via: 'link' };
      var pm = full.match(/\/place\/([^\/@?]+)/);
      if (pm) {
        var g1 = geocode_(decodeURIComponent(pm[1].replace(/\+/g, ' ')));
        if (g1) return { ok: true, lat: g1.lat, lng: g1.lng, addr: g1.addr, via: 'link' };
      }
    }
    var g = geocode_(query);
    if (g) return { ok: true, lat: g.lat, lng: g.lng, addr: g.addr, via: 'name' };
    return { ok: true, notFound: true };
  } catch (e) {
    return { ok: false, error: 'geo', message: String(e && e.message || e) };
  }
}

function walk_(pairs) {
  var cache = CacheService.getScriptCache();
  var out = [];
  for (var i = 0; i < pairs.length && i < 25; i++) {
    var a = pairs[i].a, b = pairs[i].b;
    var key = 'w:' + [a[0].toFixed(5), a[1].toFixed(5), b[0].toFixed(5), b[1].toFixed(5)].join(',');
    var hit = cache.get(key);
    if (hit !== null && hit !== undefined) { out.push(Number(hit)); continue; }
    var min = null;
    try {
      var d = Maps.newDirectionFinder().setOrigin(a[0], a[1]).setDestination(b[0], b[1])
        .setMode(Maps.DirectionFinder.Mode.WALKING).getDirections();
      if (d && d.routes && d.routes.length) min = Math.round(d.routes[0].legs[0].duration.value / 60);
    } catch (e) { min = null; }
    if (min !== null) cache.put(key, String(min), 21600);
    out.push(min);
  }
  return { ok: true, minutes: out };
}

/** 지도 기능 권한을 허용받기 위한 함수 — 편집기에서 한 번 실행 */
function authorizeMaps() {
  Logger.log(JSON.stringify(geocode_('서울역')));
  UrlFetchApp.fetch('https://www.google.com', { muteHttpExceptions: true });
  Logger.log('지도 기능 준비 완료');
}

// ───────────────────────── 매일 자동 실행: 백업 + 휴지통 비우기 ─────────────────────────

function dailyMaintenance() {
  backup_();
  purgeTrash_();
}

function backup_() {
  var folderId = getSetting_('backupFolderId');
  var folder = null;
  if (folderId) {
    try { folder = DriveApp.getFolderById(folderId); } catch (e) { folder = null; }
  }
  if (!folder) {
    folder = DriveApp.createFolder(BACKUP_FOLDER_NAME);
    setSetting_('backupFolderId', folder.getId());
  }
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
  DriveApp.getFileById(ss_().getId()).makeCopy('지구조각 백업 ' + stamp, folder);

  var limit = Date.now() - BACKUP_KEEP_DAYS * 86400000;
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    if (f.getDateCreated().getTime() < limit) f.setTrashed(true);
  }
}

function purgeTrash_() {
  withLock_(function () {
    var rows = readAll_();
    var limit = Date.now() - TRASH_KEEP_DAYS * 86400000;
    var sh = recordsSheet_();
    // 아래에서부터 지워야 행 번호가 밀리지 않음
    for (var i = rows.length - 1; i >= 0; i--) {
      var d = Number(rows[i][COL.deletedAt]) || 0;
      if (d && d < limit) {
        log_('purge', rowToRecord_(rows[i]), null);
        sh.deleteRow(i + 2);
      }
    }
  });
}

// ───────────────────────── 처음 설정 ─────────────────────────

function setup() {
  var ss = ss_();
  var rec = ss.getSheetByName(SHEET_RECORDS) || ss.insertSheet(SHEET_RECORDS);
  if (rec.getLastRow() === 0) rec.appendRow(RECORD_HEADERS);
  rec.getRange('D:D').setWrap(false);

  var log = ss.getSheetByName(SHEET_LOG) || ss.insertSheet(SHEET_LOG);
  if (log.getLastRow() === 0) log.appendRow(['time', 'action', 'id', 'type', 'before', 'after']);

  var st = ss.getSheetByName(SHEET_SETTINGS) || ss.insertSheet(SHEET_SETTINGS);
  if (st.getLastRow() === 0) {
    st.appendRow(['PIN', '']);
    st.getRange('B1').setNumberFormat('@'); // 앞자리 0 보존
    st.getRange('C1').setValue('← B1 칸에 6자리 숫자 PIN을 입력하세요');
  }

  var first = ss.getSheetByName('Sheet1') || ss.getSheetByName('시트1');
  if (first && first.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(first);

  seedChecklist_();

  // 매일 새벽 4시 백업 트리거 (중복 방지)
  var exists = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'dailyMaintenance'; });
  if (!exists) ScriptApp.newTrigger('dailyMaintenance').timeBased().everyDays(1).atHour(4).create();

  // 백업 폴더를 미리 만들고 첫 백업 실행 (권한 확인 겸)
  backup_();
}

function seedChecklist_() {
  var rows = readAll_();
  for (var i = 0; i < rows.length; i++) if (rows[i][COL.type] === 'cbig') return; // 이미 있음

  var data = [
    ['뷰티', [
      ['세면도구', ['클렌징티슈/오일 볕/밤', '아이리무버', '치약', '칫솔', '클렌징폼', '샴푸', '린스', '바디워시', '실리콘 바디브러쉬 / 진동세안기', '수건']],
      ['스킨케어', ['면봉', '토너패드', '세럼/에센스', '페이스크림', '바디로션', '헤어에센스', '팩', '알콜스왑', '썬젤']],
      ['메이크업 / 헤어', ['컨실러', '도구(스파출러, 브러쉬)', '파운데이션/쿠션/썬크림', '메베/프라이머', '퍼프', '아이섀도우', '아이라이너/언더', '하이라이터', '섀딩', '뷰러', '립', '블러셔', '빗', '픽서 / 헤어픽서', '고데기 / 에어랩', '렌즈, 인공눈물, 리뉴', '파우더', '향수']]
    ]],
    ['패션', [
      ['Outside', ['날짜별 의상', '날짜별 악세사리', '머리끈', '신발', '가방', '양말/스타킹']],
      ['Inside', ['슬리퍼', '잠옷', '팬티', '브라', '속바지/이너']]
    ]],
    ['전자제품', [
      ['필수', ['전압콘센트', '보조배터리', '충전기(어댑터2개, c타입 케이블 3개)', '에어팟']],
      ['선택', ['인화기', '폴라로이드 카메라(리필)', '멀티탭', '노트북 / 아이패드(펜슬)', '셀카봉', '방수에어팟', '손선풍기', '인증서 usb']]
    ]],
    ['etc', [
      ['생필품', ['여권', '물티슈', '우산/양산', '상비약']],
      ['편의품', ['생리대', '지갑', '손소독제', '목베개', '스크랩파일(피카츄)', '영양제', '바디시트', '샤워기필터', '위탁용 가방']]
    ]]
  ];

  var now = Date.now();
  var out = [];
  data.forEach(function (big, bi) {
    var bigId = Utilities.getUuid();
    out.push([bigId, 'cbig', '', JSON.stringify({ name: big[0], order: bi }), 1, now, '']);
    big[1].forEach(function (grp, gi) {
      var gid = Utilities.getUuid();
      out.push([gid, 'cgroup', bigId, JSON.stringify({ name: grp[0], order: gi }), 1, now, '']);
      grp[1].forEach(function (name, ii) {
        out.push([Utilities.getUuid(), 'citem', gid, JSON.stringify({ name: name, checked: false, order: ii }), 1, now, '']);
      });
    });
  });
  var sh = recordsSheet_();
  sh.getRange(sh.getLastRow() + 1, 1, out.length, RECORD_HEADERS.length).setValues(out);
  log_('seed', null, { id: '', type: 'checklist', count: out.length });
}
