const reportForm = document.querySelector('#report-form');
let cachedBuildingValue;
const reportBuildingSelect = document.querySelector('#report-building') ?? replaceCachedBuildingInput();
const retryBuildingsButton = document.querySelector('#retry-report-buildings') ??
  insertReportButton(
    'retry-report-buildings', 'Повторить загрузку корпусов',
    document.querySelector('#report-form .report-place'), 'afterend'
  );
const lookupForm = document.querySelector('#lookup-form');
const lookupResult = document.querySelector('#lookup-result');
const buildingSelect = document.querySelector('#specialist-building');
const reportList = document.querySelector('#specialist-reports');
const reportCount = document.querySelector('#specialist-count');
const legacyButton = document.querySelector('#legacy-reports') ??
  insertReportButton('legacy-reports', 'Старые заявки', reportCount, 'beforebegin');
const specialistBoard = document.querySelector('#specialist-board');
const specialistLoginForm = document.querySelector('#specialist-login-form');
let latestSpecialistSessionRequest = 0;
let latestSpecialistCatalogRequest = 0;
let latestReportRequest = 0;
let displayedLookupId;
let lookupInProgress;

function replaceCachedBuildingInput() {
  const input = reportForm.querySelector('input[name="building"]');
  const select = document.createElement('select');
  select.id = 'report-building';
  select.name = input.name;
  select.required = true;
  select.innerHTML = '<option value="">Выберите корпус</option>';
  cachedBuildingValue = input.value;
  const restoreFocus = document.activeElement === input;
  input.replaceWith(select);
  if (restoreFocus) select.focus();
  return select;
}

function insertReportButton(id, label, anchor, position) {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = id;
  button.className = 'button secondary';
  button.textContent = label;
  anchor.insertAdjacentElement(position, button);
  return button;
}

function showBuildingRetry(visible) {
  retryBuildingsButton.hidden = !visible;
  // The cached stylesheet has no rule overriding .button's display for hidden buttons.
  retryBuildingsButton.style.display = visible ? '' : 'none';
}

function populateBuildingSelect(select, buildings, selected = select.value) {
  select.innerHTML = '<option value="">Выберите корпус</option>' + buildings.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
  select.value = buildings.includes(selected) ? selected : '';
}

async function loadReportBuildings() {
  retryBuildingsButton.disabled = true;
  try {
    const {buildings} = await requestBuildingCatalog('/api/buildings');
    populateBuildingSelect(reportBuildingSelect, buildings, cachedBuildingValue);
    cachedBuildingValue = undefined;
    if (document.activeElement === retryBuildingsButton) reportBuildingSelect.focus();
    showBuildingRetry(false);
  } catch {
    showBuildingRetry(true);
    toast('Не удалось загрузить список корпусов');
  } finally {
    retryBuildingsButton.disabled = false;
  }
}

function showSpecialistBoard(authenticated) {
  document.querySelector('#specialist-login-panel').hidden = authenticated;
  specialistBoard.hidden = !authenticated;
  if (!authenticated) {
    latestSpecialistCatalogRequest++;
    latestReportRequest++;
    reportList.innerHTML = '';
    reportCount.textContent = '';
  }
}

async function checkSpecialistSession() {
  const request = ++latestSpecialistSessionRequest;
  try {
    const session = await reportRequest('/api/specialist/session');
    if (request !== latestSpecialistSessionRequest) return;
    showSpecialistBoard(session.authenticated);
    if (session.authenticated) await refreshBuildings();
  } catch (error) {
    if (request !== latestSpecialistSessionRequest) return;
    showSpecialistBoard(false);
    toast(error.message);
  }
}

const DEMO_BUILDINGS = ['Главный корпус', 'Третий корпус', 'Четвертый корпус (старый главный)', 'Медицинский корпус', 'Кампус'];
const DEMO_REPORT_KEY = 'unipulse_pages_tickets_v1';
const DEMO_SESSION_KEY = 'unipulse_specialist_demo';

function demoError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function readDemoReports() {
  try {
    const reports = JSON.parse(localStorage.getItem(DEMO_REPORT_KEY) || '[]');
    return Array.isArray(reports) ? reports : [];
  } catch {
    return [];
  }
}

function writeDemoReports(reports) {
  try {
    localStorage.setItem(DEMO_REPORT_KEY, JSON.stringify(reports));
  } catch {
    demoError('Не удалось сохранить заявки в браузере');
  }
}

function newDemoId(reports) {
  const used = new Set(reports.map(item => item.id));
  let id;
  do {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    id = 'UP-' + [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  } while (used.has(id));
  return id;
}

async function reportRequest(path, options = {}) {
  const url = new URL(path, location.origin);
  const method = options.method || 'GET';
  const authenticated = sessionStorage.getItem(DEMO_SESSION_KEY) === 'yes';
  if (url.pathname === '/api/buildings') return {buildings: DEMO_BUILDINGS};
  if (url.pathname === '/api/specialist/session') return {authenticated};
  if (url.pathname === '/api/specialist/login' && method === 'POST') {
    const {username, password} = JSON.parse(options.body || '{}');
    if (username !== 'specialist' || password !== 'demo2026') demoError('Неверный логин или пароль', 401);
    sessionStorage.setItem(DEMO_SESSION_KEY, 'yes');
    return {authenticated: true};
  }
  if (url.pathname === '/api/specialist/logout' && method === 'POST') {
    sessionStorage.removeItem(DEMO_SESSION_KEY);
    return {authenticated: false};
  }
  if (url.pathname === '/api/report-buildings') {
    if (!authenticated) demoError('Войдите как специалист', 401);
    return {buildings: DEMO_BUILDINGS};
  }
  const reports = readDemoReports();
  if (url.pathname === '/api/reports' && method === 'POST') {
    const values = JSON.parse(options.body || '{}');
    const {role, building, room, text} = values;
    if (!['Студент', 'Преподаватель'].includes(role) || !DEMO_BUILDINGS.includes(building) ||
        !String(room || '').trim() || String(room).length > 80 ||
        String(text || '').trim().length < 10 || String(text).length > 2000) {
      demoError('Проверьте поля заявки');
    }
    const report = {id: newDemoId(reports), role, building, room: room.trim(), text: text.trim(), status: 'Новая', created_at: new Date().toISOString()};
    writeDemoReports([...reports, report]);
    return report;
  }
  if (url.pathname === '/api/reports' && method === 'GET') {
    if (!authenticated) demoError('Войдите как специалист', 401);
    const legacy = url.searchParams.get('legacy') === '1';
    const building = url.searchParams.get('building');
    return {reports: reports.filter(item => legacy ? !DEMO_BUILDINGS.includes(item.building) : item.building === building).reverse()};
  }
  if (url.pathname.startsWith('/api/reports/')) {
    const id = decodeURIComponent(url.pathname.slice('/api/reports/'.length)).toUpperCase();
    const index = reports.findIndex(item => item.id === id);
    if (index < 0) demoError('Заявка не найдена', 404);
    if (method === 'GET') return reports[index];
    if (!authenticated) demoError('Войдите как специалист', 401);
    if (method === 'DELETE') {
      reports.splice(index, 1);
      writeDemoReports(reports);
      return {deleted: true};
    }
    if (method === 'PATCH') {
      const {status} = JSON.parse(options.body || '{}');
      if (!['В работе', 'Решена'].includes(status)) demoError('Неверный статус');
      reports[index].status = status;
      writeDemoReports(reports);
      return reports[index];
    }
  }
  demoError('Неизвестный запрос', 404);
}

async function requestBuildingCatalog(path) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    return await reportRequest(path, {signal: controller.signal});
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Не удалось загрузить список корпусов');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function reportStatusClass(status) {
  return status === 'Решена' ? 'verified' : status === 'В работе' ? '' : 'pending';
}

function countLabel(count, one, few, many) {
  if (count % 100 >= 11 && count % 100 <= 14) return many;
  if (count % 10 === 1) return one;
  if (count % 10 >= 2 && count % 10 <= 4) return few;
  return many;
}

const REPORT_GROUP_WINDOW_MS = 24 * 60 * 60 * 1000;
const NETWORK_TOPIC = 'Сеть и доступ к UComplex';
const REPORT_TOPICS = [
  [NETWORK_TOPIC, /^(?:wi[-‐‑–]?fi|вай[-‐‑–]?фа(?:й|я|ю|ем|е)|интернет(?:а|у|ом|е)?|сет(?:ь|и|ью|ей|ям|ями|ях)|ucomplex|юкомплекс)$/u],
  ['Проектор', /^проектор(?:а|у|ом|е|ы|ов|ам|ами|ах)?$/u],
  ['Освещение', /^(?:освещени(?:е|я|ю|ем|и)|ламп(?:а|ы|е|у|ой|ам|ами|ах)?|свет(?:а|у|ом|е)?)$/u],
  ['Температура', /^(?:отоплени(?:е|я|ю|ем|и)|кондиционер(?:а|у|ом|е|ы|ов|ам|ами|ах)?|холодно|жарко)$/u],
  ['Вода и сантехника', /^(?:вод(?:а|ы|е|у|ой)|кран(?:а|у|ом|е|ы|ов|ам|ами|ах)?|туалет(?:а|у|ом|е|ы|ов|ам|ами|ах)?|сануз(?:ел|ла|лу|лом|ле|лы|лов|лам|лами|лах))$/u],
  ['Лифт', /^лифт(?:а|у|ом|е|ы|ов|ам|ами|ах)?$/u],
];

// Every clause must describe campus network or UComplex access symptoms.
const NETWORK_SYMPTOMS = [
  /^(?:нет|пропал[аи]?|не работает) (?:wi[-‐‑–]?fi|вай[-‐‑–]?фа[йя]|интернет[а]?|(?:беспроводной )?сет[ьи])$/u,
  /^(?:wi[-‐‑–]?fi|вай[-‐‑–]?фай|интернет|(?:беспроводная )?сеть) (?:не работает|пропал[аи]?)$/u,
  /^(?:подключиться к (?:сети|интернету|wi[-‐‑–]?fi) не (?:получается|удается)|не (?:удается|получается) подключиться к (?:сети|интернету|wi[-‐‑–]?fi))$/u,
  /^(?:(?:с компьютера|на компьютере) )?(?:(?:(?:я|мы) )?не (?:могу|можем|смог(?:ла|ли)?|удается|удалось|получается|получилось) открыть (?:ucomplex|юкомплекс)|(?:ucomplex|юкомплекс) не открывается|не открывается (?:ucomplex|юкомплекс))(?: с компьютера| на компьютере)?$/u,
];
const PROJECTOR_POWER_FAILURE = /^(?:проектор не включается|не включается проектор)$/u;
const CEILING_LEAK = /^(?:(?:из|с) потолка (?:(?:капает|течет|льется) вода|вода (?:капает|течет|льется))|вода (?:капает|течет|льется) (?:из|с) потолка)(?: на (?:парт[ыу]|стол[ы]?|пол))?$/u;
const REPORT_LOCATION = /(^|[^\p{L}\p{N}-])(?:в )?(?:(?:аудитори[яию]|кабинет[ае]?|комнат[аеыу]|ауд|каб) +|(?:ауд|каб)\. *)(?:№ *)?((?=[\p{L}\p{N}./‐‑–-]*\d)[\p{L}\p{N}‐‑–-]+(?:[./][\p{L}\p{N}‐‑–-]+)*)(?![\p{L}\p{N}‐‑–-])/gu;
const UNSPECIFIED_LOCATION = /(^| )в (?:аудитории|кабинете|комнате)(?=$|[ ,.!\n;…])/gu;
const BUILDING_REFERENCE = /(?:^|[^\p{L}\p{N}])(?:корпус(?:а|е|ом)?|кампус(?:а|е|ом)?)(?=$|[^\p{L}\p{N}])/u;
const BUILDING_NAMES = new Map([
  ['главный корпус', /(^|[^\p{L}\p{N}-])(?:в )?(?<!старый |старом |старого )главн(?:ый|ом|ого) корпус(?:е|а)?(?=$|[^\p{L}\p{N}-])/gu],
  ['третий корпус', /(^|[^\p{L}\p{N}-])(?:в )?трет(?:ий|ьем|ьего) корпус(?:е|а)?(?=$|[^\p{L}\p{N}-])/gu],
  ['четвертый корпус (старый главный)', /(^|[^\p{L}\p{N}-])(?:в )?(?:(?:четверт(?:ый|ом|ого) корпус(?:е|а)?)(?: \(старый главный\))?|стар(?:ый|ом|ого) главн(?:ый|ом|ого) корпус(?:е|а)?)(?=$|[^\p{L}\p{N}-])/gu],
  ['медицинский корпус', /(^|[^\p{L}\p{N}-])(?:в )?медицинск(?:ий|ом|ого) корпус(?:е|а)?(?=$|[^\p{L}\p{N}-])/gu],
  ['кампус', /(^|[^\p{L}\p{N}-])(?:в )?кампус(?:е|а)?(?=$|[^\p{L}\p{N}-])/gu],
]);

const REPORT_FAILURE = /^(?:слома\p{L}*|полом\p{L}*|неисправ\p{L}*|пропал\p{L}*|перегор\p{L}*|протеч\p{L}*|подтека\p{L}*|засор\p{L}*|трещин\p{L}*|застрял\p{L}*|мерца\p{L}*|холодно|жарко)$/u;
const REPORT_OPERATION = /^(?:работа\p{L}*|включа\p{L}*|запуска\p{L}*|открыва\p{L}*|подключа\p{L}*|показыва\p{L}*|гор\p{L}*|слива\p{L}*|уход\p{L}*|едет)$/u;
const SPECIFIC_REPORT_SUBJECT = /^(?:экран|телевизор|компьютер|монитор|клавиатур|розетк|выключател|двер|окн|окон|потол|стен|труб|батаре|электропитани|трещин|протеч|засор)\p{L}*$/u;
const NUMBERED_ROOM = /^(?:\p{L}{1,3}-?)?\d{1,5}\p{L}?(?:[-./](?:\p{L}{1,3}-?)?\d{1,5}\p{L}?)*$/u;
const NAMED_ROOM_MENTIONS = new Map([
  ['актовом зале', 'актовый зал'],
  ['библиотеке', 'библиотека'],
  ['гардеробе', 'гардероб'],
  ['конференц-зале', 'конференц-зал'],
  ['спортзале', 'спортзал'],
  ['спортивном зале', 'спортивный зал'],
  ['столовой', 'столовая'],
]);
const NAMED_ROOMS = new Set(NAMED_ROOM_MENTIONS.values());
const namedRoomPattern = [...NAMED_ROOM_MENTIONS.keys()].join('|');
const NAMED_ROOM_LOCATION = new RegExp(
  String.raw`(^|[^\p{L}\p{N}-])в (${namedRoomPattern})(?=$|[^\p{L}\p{N}-])`, 'gu'
);

function reportWords(text) {
  return text.match(/[\p{L}\p{N}]+(?:[-‐‑–][\p{L}\p{N}]+)*/gu) ?? [];
}

function namesSpecificFailure(clause) {
  const words = reportWords(clause);
  if (words.includes('ничего')) return false;
  const namesSubject = words.some(word => SPECIFIC_REPORT_SUBJECT.test(word) ||
    REPORT_TOPICS.some(([, pattern]) => pattern.test(word)));
  return namesSubject && (words.some((word, index) => REPORT_FAILURE.test(word) || word === 'нет' ||
    (word === 'не' && REPORT_OPERATION.test(words[index + 1] ?? ''))) ||
    /(?:течет|льется) (?:вода )?(?:на пол|по полу)/u.test(clause));
}

function classifyReport(description, building, room) {
  const text = String(description ?? '').trim();
  const wording = text.toLocaleLowerCase('ru-RU').replace(/ё/gu, 'е').replace(/[‐‑–]/gu, '-')
    .replace(/(^|[^\p{L}])вай\s+фай(?=$|[^\p{L}])/gu, '$1вай-фай').replace(/[^\S\n]+/gu, ' ');
  const normalized = wording.replace(/\s+/gu, ' ').replace(/[.!…]+$/u, '').trimEnd();
  const tokens = reportWords(normalized);
  const topics = REPORT_TOPICS.filter(([, pattern]) => tokens.some(token => pattern.test(token)));
  const topic = topics.length === 1 ? topics[0][0] : 'Другое';

  if (topics.length > 1) return {topic};
  if ([...wording.matchAll(REPORT_LOCATION)].some(([, , mentionedRoom]) => reportRoomKey(mentionedRoom) !== room)) {
    return {topic};
  }
  if ([...wording.matchAll(NAMED_ROOM_LOCATION)].some(([, , mentionedRoom]) => NAMED_ROOM_MENTIONS.get(mentionedRoom) !== room)) {
    return {topic};
  }
  const buildingName = BUILDING_NAMES.get(building);
  const place = wording.replace(REPORT_LOCATION, '$1').replace(NAMED_ROOM_LOCATION, '$1')
    .replace(UNSPECIFIED_LOCATION, '$1');
  const details = buildingName ? place.replace(buildingName, '$1') : place;
  if (BUILDING_REFERENCE.test(details)) return {topic};
  const symptom = details.replace(/\s+/gu, ' ').replace(/[.!…]+$/u, '').trim();
  const clauseBoundary = topic === NETWORK_TOPIC ? /[:,.!;…\n]+/u : /[,.!;…\n]+/u;
  const clauses = details.split(clauseBoundary).map(clause => clause.replace(/\s+/gu, ' ').trim()).filter(Boolean);
  if (topic === NETWORK_TOPIC) {
    if (clauses.length && clauses.every(clause => NETWORK_SYMPTOMS.some(pattern =>
      pattern.test(clause.replace(/^(?:(?:опять|снова|повторно) +)+/u, ''))))) {
      return {topic, issueKey: 'network-outage', evidence: 'Сообщения о потере доступа к сети или UComplex'};
    }
    return {topic};
  }
  if (topic === 'Проектор' && PROJECTOR_POWER_FAILURE.test(symptom)) {
    return {topic, issueKey: 'projector-power', evidence: 'Сообщения о том, что проектор не включается'};
  }
  if (topic === 'Вода и сантехника' && CEILING_LEAK.test(symptom)) {
    return {topic, issueKey: 'ceiling-leak', evidence: 'Сообщения о воде, капающей или текущей с потолка'};
  }

  if (text.length >= 10 && clauses.some(namesSpecificFailure)) {
    const compact = text.replace(/\s+/gu, ' ');
    const excerpt = compact.length > 120 ? compact.slice(0, 120) + '…' : compact;
    return {topic, issueKey: ['text', normalized], evidence: `Совпадает описание «${excerpt}»`};
  }
  return {topic};
}

function reportRoomKey(value) {
  const room = String(value ?? '').trim().toLocaleLowerCase('ru-RU').replace(/\s+/gu, ' ')
    .replace(/ё/gu, 'е').replace(/[‐‑–]/gu, '-')
    .replace(/^(?:(?:аудитория|кабинет|комната|ауд|каб) +|(?:ауд|каб)\. *)/u, '')
    .replace(/^№ */u, '').replace(/[.!?…]+$/u, '').trim();
  return NUMBERED_ROOM.test(room) || NAMED_ROOMS.has(room) ? room : '';
}

function groupReports(reports) {
  const groups = [];
  const latestGroups = new Map();
  const ordered = reports.map(report => ({report, time: Date.parse(report.created_at)}))
    .sort((a, b) => (b.time || 0) - (a.time || 0));
  for (const {report, time} of ordered) {
    const building = String(report.building ?? '').trim().toLocaleLowerCase('ru-RU');
    const room = reportRoomKey(report.room);
    const {topic, issueKey, evidence} = classifyReport(report.text, building, room);
    const key = issueKey && building && room && Number.isFinite(time)
      ? JSON.stringify([building, room, topic, issueKey])
      : null;
    let group = latestGroups.get(key);
    if (!group || group.latestTime - time > REPORT_GROUP_WINDOW_MS) {
      group = {topic, evidence, latestTime: time, reports: []};
      groups.push(group);
      if (key !== null) latestGroups.set(key, group);
    }
    group.reports.push(report);
  }
  return groups.sort((a, b) => b.reports.length - a.reports.length);
}

function renderReportCard(report) {
  const timestamp = Date.parse(report.created_at);
  const dateLabel = Number.isFinite(timestamp) ? ` · ${new Date(timestamp).toLocaleString('ru-RU')}` : '';
  return `<article class="panel specialist-report">
    <div class="specialist-report-top"><b>${escapeHtml(report.id)}</b><span class="badge ${reportStatusClass(report.status)}">${escapeHtml(report.status)}</span></div>
    <p class="report-meta">${escapeHtml(report.role)} · ${escapeHtml(report.building)}, аудитория ${escapeHtml(report.room)}${dateLabel}</p>
    <p>${escapeHtml(report.text)}</p>
    <div class="specialist-actions"><button class="button secondary" data-report-id="${escapeHtml(report.id)}" data-status="В работе" ${report.status === 'В работе' ? 'disabled' : ''}>Взять в работу</button><button class="button primary" data-report-id="${escapeHtml(report.id)}" data-status="Решена" ${report.status === 'Решена' ? 'disabled' : ''}>Отметить решённой</button><button class="button secondary delete-report" data-delete-id="${escapeHtml(report.id)}">Удалить заявку</button></div>
  </article>`;
}

function renderReportGroup(group) {
  const first = group.reports[0];
  const multiple = group.reports.length > 1;
  const basis = multiple
    ? 'Совпадают корпус и аудитория. Сообщения поступили в течение суток. Связь требует проверки.'
    : 'Пока нет достаточных оснований объединять с другими обращениями.';
  return `<section class="report-group"><div class="panel report-group-head">
    <div><small>${multiple ? 'ВОЗМОЖНАЯ ОБЩАЯ ПРОБЛЕМА' : 'ОТДЕЛЬНОЕ ОБРАЩЕНИЕ'}</small><h3>${escapeHtml(group.topic)}</h3></div>
    <strong>${group.reports.length} ${countLabel(group.reports.length, 'обращение', 'обращения', 'обращений')}</strong>
    <p>${escapeHtml(first.building)}, аудитория ${escapeHtml(first.room)}</p>
    ${multiple ? `<p><b>Общий признак:</b> ${escapeHtml(group.evidence)}</p>` : ''}
    <p>${basis}</p><p><b>Исходные ID:</b> ${group.reports.map(item => escapeHtml(item.id)).join(', ')}</p>
    <p><b>Рекомендация:</b> Проверить ситуацию на месте и подтвердить причину перед закрытием заявок.</p>
  </div>${group.reports.map(renderReportCard).join('')}</section>`;
}

function reportSummary(report) {
  return `<div class="report-result"><b>${escapeHtml(report.id)}</b> <span class="badge ${reportStatusClass(report.status)}">${escapeHtml(report.status)}</span><p>${escapeHtml(report.building)}, аудитория ${escapeHtml(report.room)}</p><small>${escapeHtml(report.text)}</small></div>`;
}

reportForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = reportForm.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(reportForm));
  button.disabled = true;
  try {
    const report = await reportRequest('/api/reports', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(values)
    });
    const success = document.querySelector('#report-success');
    success.innerHTML = `<b>Заявка ${escapeHtml(report.id)} отправлена специалисту корпуса ${escapeHtml(report.building)}.</b><p>Сохраните номер, чтобы проверять статус.</p>`;
    success.hidden = false;
    document.querySelector('#lookup-id').value = report.id;
    reportForm.reset();
    success.tabIndex = -1;
    success.focus({preventScroll: true});
    success.scrollIntoView({behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'nearest'});
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
});

lookupForm.addEventListener('submit', async event => {
  event.preventDefault();
  const id = document.querySelector('#lookup-id').value.trim().toUpperCase();
  const request = {id};
  lookupInProgress = request;
  try {
    const report = await reportRequest(`/api/reports/${encodeURIComponent(id)}`);
    if (lookupInProgress !== request) return;
    displayedLookupId = report.id;
    lookupResult.innerHTML = reportSummary(report);
  } catch (error) {
    if (lookupInProgress !== request) return;
    displayedLookupId = undefined;
    lookupResult.textContent = error.message;
  } finally {
    if (lookupInProgress === request) lookupInProgress = undefined;
  }
});

async function refreshBuildings() {
  const request = ++latestSpecialistCatalogRequest;
  try {
    const {buildings} = await requestBuildingCatalog('/api/report-buildings');
    if (request !== latestSpecialistCatalogRequest || specialistBoard.hidden) return;
    populateBuildingSelect(buildingSelect, buildings);
    await refreshReports();
  } catch (error) {
    if (request === latestSpecialistCatalogRequest && !specialistBoard.hidden) toast(error.message);
  }
}

async function refreshReports() {
  if (specialistBoard.hidden) return;
  const request = ++latestReportRequest;
  const building = buildingSelect.value;
  const legacy = legacyButton.getAttribute('aria-pressed') === 'true';
  reportCount.textContent = '';
  if (!building && !legacy) {
    reportList.innerHTML = '<div class="panel"><p>Выберите корпус, чтобы увидеть заявки.</p></div>';
    return;
  }
  reportList.innerHTML = '<div class="panel"><p>Загружаем заявки…</p></div>';
  const query = legacy ? 'legacy=1' : `building=${encodeURIComponent(building)}`;
  const emptyMessage = legacy ? 'Старых заявок нет.' : 'В этом корпусе пока нет заявок.';
  try {
    const {reports} = await reportRequest(`/api/reports?${query}`);
    if (request !== latestReportRequest) return;
    reportCount.textContent = `${reports.length} ${countLabel(reports.length, 'заявка', 'заявки', 'заявок')}`;
    reportList.innerHTML = reports.length
      ? `<p class="report-group-note">Возможные группы по месту и теме. Специалист проверяет связь между сообщениями.</p>${groupReports(reports).map(renderReportGroup).join('')}`
      : `<div class="panel"><p>${emptyMessage}</p></div>`;
  } catch (error) {
    if (request !== latestReportRequest) return;
    reportList.innerHTML = '<div class="panel"><p>Не удалось загрузить заявки.</p></div>';
    toast(error.message);
  }
}

async function reconcileDeletedReport(id) {
  const lookupWasPending = lookupInProgress?.id === id;
  if (lookupWasPending) lookupInProgress = undefined;
  if (displayedLookupId === id || lookupWasPending) {
    displayedLookupId = undefined;
    lookupResult.textContent = 'Заявка не найдена';
  }
  await refreshReports();
}

reportList.addEventListener('click', async event => {
  const deleteButton = event.target.closest('button[data-delete-id]');
  if (deleteButton) {
    const id = deleteButton.dataset.deleteId;
    if (!window.confirm(`Удалить заявку ${id}? Это действие нельзя отменить.`)) return;
    deleteButton.disabled = true;
    let alreadyDeleted = false;
    try {
      await reportRequest(`/api/reports/${encodeURIComponent(id)}`, {method: 'DELETE'});
    } catch (error) {
      if (error.status !== 404) {
        deleteButton.disabled = false;
        toast(error.message);
        return;
      }
      alreadyDeleted = true;
    }
    await reconcileDeletedReport(id);
    toast(alreadyDeleted ? 'Заявка уже удалена' : 'Заявка удалена');
    return;
  }
  const button = event.target.closest('button[data-report-id]');
  if (!button) return;
  const id = button.dataset.reportId;
  button.disabled = true;
  try {
    await reportRequest(`/api/reports/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({status: button.dataset.status})
    });
    await refreshReports();
    toast('Статус заявки обновлён');
  } catch (error) {
    if (error.status === 404) {
      await reconcileDeletedReport(id);
      toast('Заявка уже удалена');
      return;
    }
    button.disabled = false;
    toast(error.message);
  }
});

buildingSelect.addEventListener('change', () => {
  legacyButton.setAttribute('aria-pressed', 'false');
  return refreshReports();
});
legacyButton.setAttribute('aria-pressed', 'false');
legacyButton.addEventListener('click', () => {
  const legacy = legacyButton.getAttribute('aria-pressed') !== 'true';
  legacyButton.setAttribute('aria-pressed', String(legacy));
  buildingSelect.value = '';
  return refreshReports();
});
retryBuildingsButton.addEventListener('click', loadReportBuildings);
document.querySelector('#refresh-reports').addEventListener('click', refreshBuildings);
document.querySelector('[data-view="specialist"]').addEventListener('click', checkSpecialistSession);
specialistLoginForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = specialistLoginForm.querySelector('button');
  button.disabled = true;
  try {
    await reportRequest('/api/specialist/login', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(Object.fromEntries(new FormData(specialistLoginForm)))
    });
    specialistLoginForm.reset();
    latestSpecialistSessionRequest++;
    showSpecialistBoard(true);
    toast('Вход выполнен');
    refreshBuildings();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
});
document.querySelector('#specialist-logout').addEventListener('click', async () => {
  try {
    await reportRequest('/api/specialist/logout', {method: 'POST'});
    latestSpecialistSessionRequest++;
    showSpecialistBoard(false);
    toast('Вы вышли из панели');
  } catch (error) {
    toast(error.message);
  }
});
showBuildingRetry(false);
loadReportBuildings();
