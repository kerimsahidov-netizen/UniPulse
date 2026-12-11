const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const test = require('node:test');
const {runInNewContext} = require('node:vm');

const serverScript = readFileSync(join(__dirname, '../static/reports.js'), 'utf8');
const pagesHtml = readFileSync(join(__dirname, '../docs/index.html'), 'utf8');
const pagesScript = pagesHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const buildings = ['Главный корпус', 'Третий корпус', 'Четвертый корпус (старый главный)', 'Медицинский корпус', 'Кампус'];

function createBrowser(fetch, missing = []) {
  const elements = new Map();
  const missingSelectors = new Set(missing);
  const toasts = [];
  function createElement(tagName) {
    const attributes = new Map();
    return {
      tagName: tagName?.toUpperCase(), value: '', innerHTML: '', hidden: false, style: {},
      addEventListener(event, handler) { this['on' + event] = handler; },
      getAttribute(name) { return attributes.get(name); },
      setAttribute(name, value) { attributes.set(name, value); },
      focus() { document.activeElement = this; },
      insertAdjacentElement(position, element) {
        const selector = '#' + element.id;
        missingSelectors.delete(selector);
        elements.set(selector, element);
      },
      replaceWith(element) {
        for (const [selector, node] of elements) {
          if (node === this) {
            elements.delete(selector);
            missingSelectors.add(selector);
          }
        }
        this.insertAdjacentElement('afterend', element);
      }
    };
  }
  const document = {
    createElement,
    querySelector(selector) {
      if (missingSelectors.has(selector)) return null;
      if (!elements.has(selector)) elements.set(selector, createElement());
      return elements.get(selector);
    },
    querySelectorAll: () => []
  };
  const sandbox = {document, fetch, AbortController, setTimeout, clearTimeout, escapeHtml: String, toast: message => toasts.push(message)};
  return {sandbox, select: document.querySelector, toasts};
}

function jsonResponse(data, status = 200) {
  return {ok: status >= 200 && status < 300, status, json: async () => data};
}

function optionValues(element) {
  return [...element.innerHTML.matchAll(/<option value="([^"]+)">/g)].map(match => match[1]);
}

test('reporter can retry loading the catalog without losing draft fields', async () => {
  let requests = 0;
  const {sandbox, select} = createBrowser(async () => {
    if (++requests === 1) throw new Error('Temporary connection failure');
    return jsonResponse({buildings});
  });
  const room = select('[name="room"]');
  const retry = select('#retry-report-buildings');
  const catalog = select('#report-building');
  room.value = '203';
  retry.hidden = true;

  await runInNewContext(serverScript, sandbox);
  assert.equal(retry.hidden, false);
  assert.deepEqual(optionValues(catalog), []);
  await retry.onclick();
  assert.deepEqual(optionValues(catalog), buildings);
  assert.equal(retry.hidden, true);
  assert.equal(room.value, '203');
});

test('a stalled catalog request times out and can be retried without losing the draft', async () => {
  let requests = 0;
  let firstSignal;
  const {sandbox, select} = createBrowser((path, options) => {
    assert.equal(path, '/api/buildings');
    if (++requests > 1) return Promise.resolve(jsonResponse({buildings}));
    firstSignal = options?.signal;
    return new Promise((resolve, reject) => {
      firstSignal?.addEventListener('abort', () => reject(firstSignal.reason), {once: true});
    });
  });
  let expire;
  sandbox.setTimeout = (callback, delay) => {
    assert.ok(Number.isFinite(delay) && delay > 0);
    expire = callback;
    return 1;
  };
  sandbox.clearTimeout = () => { expire = undefined; };
  const retry = select('#retry-report-buildings');
  const catalog = select('#report-building');
  const room = select('[name="room"]');
  const description = select('[name="text"]');
  retry.hidden = true;
  room.value = '203';
  description.value = 'Не работает проектор';

  const initialLoad = runInNewContext(serverScript, sandbox);
  assert.equal(retry.disabled, true);
  expire?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retry.hidden, false);
  assert.equal(retry.disabled, false);
  assert.equal(firstSignal.aborted, true);
  await initialLoad;

  await retry.onclick();
  assert.equal(requests, 2);
  assert.deepEqual(optionValues(catalog), buildings);
  assert.equal(retry.hidden, true);
  assert.equal(room.value, '203');
  assert.equal(description.value, 'Не работает проектор');
  assert.equal(expire, undefined);
});

test('cached HTML without the new buttons supports catalog retry and old reports', async () => {
  let catalogRequests = 0;
  const oldReport = {
    id: 'UP-OLD', building: 'Корпус А', role: 'Студент', room: '203',
    text: 'Не работает проектор', status: 'Новая', created_at: '2026-12-01T10:00:00Z'
  };
  const {sandbox, select} = createBrowser(path => {
    if (path === '/api/buildings') {
      if (++catalogRequests === 1) return Promise.reject(new Error('Temporary connection failure'));
      return Promise.resolve(jsonResponse({buildings}));
    }
    if (path === '/api/report-buildings') return Promise.resolve(jsonResponse({buildings}));
    if (path === '/api/specialist/session') return Promise.resolve(jsonResponse({authenticated: true}));
    if (path === '/api/reports?legacy=1') return Promise.resolve(jsonResponse({reports: [oldReport]}));
    throw new Error(`Unexpected request: ${path}`);
  }, ['#retry-report-buildings', '#legacy-reports']);
  const room = select('[name="room"]');
  const description = select('[name="text"]');
  room.value = '203';
  description.value = 'Не работает проектор';

  await runInNewContext(serverScript, sandbox);
  const retry = select('#retry-report-buildings');
  assert.ok(retry, 'cached markup should receive a retry button');
  assert.equal(retry.type, 'button');
  assert.equal(retry.hidden, false);
  assert.equal(retry.style.display, '');
  assert.equal(retry.disabled, false);
  await retry.onclick();
  assert.equal(catalogRequests, 2);
  assert.equal(retry.hidden, true);
  assert.equal(retry.style.display, 'none');
  assert.equal(room.value, '203');
  assert.equal(description.value, 'Не работает проектор');
  assert.deepEqual(optionValues(select('#report-building')), buildings);

  await select('[data-view="specialist"]').onclick();
  assert.deepEqual(optionValues(select('#specialist-building')), buildings);
  const legacy = select('#legacy-reports');
  assert.ok(legacy, 'cached markup should receive an old reports button');
  assert.equal(legacy.getAttribute('aria-pressed'), 'false');
  await legacy.onclick();
  assert.equal(legacy.getAttribute('aria-pressed'), 'true');
  assert.match(select('#specialist-reports').innerHTML, /data-report-id="UP-OLD"/);
});

test('pre-catalog HTML recovers with a building select after a successful retry', async () => {
  for (const [typedBuilding, expectedBuilding] of [[buildings[2], buildings[2]], ['Корпус А', '']]) {
    let requests = 0;
    const {sandbox, select} = createBrowser(async () => {
      if (++requests === 1) throw new Error('Temporary connection failure');
      return jsonResponse({buildings});
    }, ['#report-building', '#retry-report-buildings', '#legacy-reports']);
    const inputSelector = 'input[name="building"]';
    const input = select(inputSelector);
    input.name = 'building';
    input.value = typedBuilding;
    select('#report-form').querySelector = select;
    const room = select('[name="room"]');
    const description = select('[name="text"]');
    room.value = '203';
    description.value = 'Не работает проектор';

    await runInNewContext(serverScript, sandbox);
    const retry = select('#retry-report-buildings');
    assert.equal(retry.hidden, false);
    await retry.onclick();
    assert.equal(requests, 2);
    assert.equal(retry.hidden, true, 'the valid catalog response should recover the cached form');
    const catalog = select('#report-building');
    assert.equal(catalog.tagName, 'SELECT');
    assert.equal(catalog.name, 'building');
    assert.equal(catalog.required, true);
    assert.deepEqual(optionValues(catalog), buildings);
    assert.equal(catalog.value, expectedBuilding);
    assert.equal(select(inputSelector), null);
    assert.equal(room.value, '203');
    assert.equal(description.value, 'Не работает проектор');
  }
});

test('a stalled specialist catalog can time out, be retried, and never lock the login form', async () => {
  let catalogRequests = 0;
  let loginRequests = 0;
  const pendingSignals = [];
  const {sandbox, select} = createBrowser(async (path, options) => {
    if (path === '/api/specialist/login') loginRequests++;
    if (path === '/api/report-buildings' && ++catalogRequests <= 2) {
      const signal = options?.signal;
      pendingSignals.push(signal);
      return new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), {once: true});
      });
    }
    return jsonResponse({buildings});
  });
  const timers = new Map();
  let nextTimer = 0;
  sandbox.setTimeout = (callback, delay) => {
    assert.ok(Number.isFinite(delay) && delay > 0);
    const timer = ++nextTimer;
    timers.set(timer, callback);
    return timer;
  };
  sandbox.clearTimeout = timer => timers.delete(timer);
  sandbox.FormData = class { *[Symbol.iterator]() {} };
  const login = select('#specialist-login-form');
  const loginButton = {};
  login.querySelector = () => loginButton;
  login.reset = () => {};
  const event = {preventDefault() {}};

  await runInNewContext(serverScript, sandbox);
  const firstLogin = login.onsubmit(event);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(select('#specialist-board').hidden, false);
  assert.equal(loginButton.disabled, false, 'catalog loading should not keep the login button disabled');
  await firstLogin;

  await select('#specialist-logout').onclick();
  assert.equal(select('#specialist-login-panel').hidden, false);
  assert.equal(loginButton.disabled, false);
  await login.onsubmit(event);
  assert.equal(loginRequests, 2);
  assert.equal(select('#specialist-board').hidden, false);

  assert.equal(pendingSignals.length, 2);
  assert.equal(timers.size, 2);
  for (const expire of timers.values()) expire();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(pendingSignals.every(signal => signal?.aborted), 'both specialist catalog requests should have a deadline');
  await select('#refresh-reports').onclick();
  assert.equal(catalogRequests, 3);
  assert.deepEqual(optionValues(select('#specialist-building')), buildings);
  assert.equal(timers.size, 0);
});

test('a late response does not replace the results or count for the selected building', async () => {
  const pending = new Map();
  const {sandbox, select, toasts} = createBrowser(path => {
    if (path === '/api/buildings') return Promise.resolve(jsonResponse({buildings}));
    return new Promise(resolve => pending.set(path, resolve));
  });
  await runInNewContext(serverScript, sandbox);
  const filter = select('#specialist-building');
  const list = select('#specialist-reports');
  const count = select('#specialist-count');
  const legacy = select('#legacy-reports');

  const archived = legacy.onclick();
  pending.get('/api/reports?legacy=1')(jsonResponse({reports: []}));
  await archived;
  assert.match(list.innerHTML, /Старых заявок нет/);

  filter.value = buildings[0];
  const older = filter.onchange();
  assert.equal(legacy.getAttribute('aria-pressed'), 'false');
  filter.value = buildings[1];
  const newer = filter.onchange();
  pending.get('/api/reports?building=' + encodeURIComponent(buildings[1]))(jsonResponse({reports: []}));
  await newer;
  pending.get('/api/reports?building=' + encodeURIComponent(buildings[0]))(jsonResponse({reports: [{
    id: 'UP-OLD', building: buildings[0], role: 'Студент', room: '203',
    text: 'Не работает проектор', status: 'Новая', created_at: '2026-12-01T10:00:00Z'
  }]}));
  await older;
  assert.match(list.innerHTML, /В этом корпусе пока нет заявок/);
  assert.doesNotMatch(list.innerHTML, /UP-OLD/);
  assert.equal(count.textContent, '0 заявок');
  assert.deepEqual(toasts, []);
});

test('a session check started before logout cannot reopen the specialist board', async () => {
  let finishSessionCheck;
  const {sandbox, select, toasts} = createBrowser(path => {
    if (path === '/api/buildings') return Promise.resolve(jsonResponse({buildings}));
    if (path === '/api/specialist/session') return new Promise(resolve => { finishSessionCheck = resolve; });
    if (path === '/api/specialist/logout') return Promise.resolve(jsonResponse({authenticated: false}));
    throw new Error(`Unexpected request: ${path}`);
  });
  await runInNewContext(serverScript, sandbox);
  const board = select('#specialist-board');
  const login = select('#specialist-login-panel');
  board.hidden = false;
  login.hidden = true;

  const oldCheck = select('[data-view="specialist"]').onclick();
  await select('#specialist-logout').onclick();
  finishSessionCheck(jsonResponse({authenticated: true}));
  await oldCheck;

  assert.equal(board.hidden, true);
  assert.equal(login.hidden, false);
  assert.deepEqual(toasts, ['Вы вышли из панели']);
});

test('Pages allows specialists to find and update old reports outside the building catalog', () => {
  const {sandbox, select} = createBrowser();
  const key = 'unipulse_pages_tickets_v1';
  const reports = [
    {id: 'UP-OLD', building: 'Корпус А', role: 'Студент', room: '203', text: 'Старая заявка', status: 'Новая'},
    {id: 'UP-NEW', building: buildings[0], role: 'Студент', room: '203', text: 'Новая заявка', status: 'Новая'}
  ];
  const localStorage = new Map([[key, JSON.stringify(reports)]]);
  runInNewContext(pagesScript, {
    ...sandbox,
    localStorage: {getItem: key => localStorage.get(key), setItem: (key, value) => localStorage.set(key, value)},
    sessionStorage: {getItem: () => 'yes'},
    setTimeout() {},
    clearTimeout() {}
  });
  const filter = select('#building-filter');
  const legacy = select('#legacy-reports');
  const tickets = select('#tickets');
  assert.deepEqual(optionValues(select('#report-building')), buildings);
  assert.deepEqual(optionValues(filter), buildings);
  legacy.onclick();
  assert.match(tickets.innerHTML, /UP-OLD/);
  assert.match(tickets.innerHTML, /Корпус А/);
  assert.doesNotMatch(tickets.innerHTML, /UP-NEW/);
  clickPagesTicket(tickets, 'UP-OLD', {status: 'Решена'});
  assert.equal(JSON.parse(localStorage.get(key))[0].status, 'Решена');

  filter.value = buildings[0];
  filter.onchange();
  assert.equal(legacy.getAttribute('aria-pressed'), 'false');
  assert.match(tickets.innerHTML, /UP-NEW/);
  assert.doesNotMatch(tickets.innerHTML, /UP-OLD/);
});

test('specialist groups related reports but keeps different issues and rooms separate', async () => {
  const reports = [
    {id: 'UP-NET-1', building: buildings[0], room: '305', role: 'Студент', text: 'В аудитории нет интернета', status: 'Новая'},
    {id: 'UP-NET-2', building: buildings[0], room: 'аудитория 305', role: 'Преподаватель', text: 'Не работает Wi-Fi', status: 'Новая'},
    {id: 'UP-NET-3', building: buildings[0], room: '305', role: 'Студент', text: 'Не смогли открыть UComplex', status: 'Новая'},
    {id: 'UP-PROJECTOR', building: buildings[0], room: '305', role: 'Студент', text: 'Не работает проектор', status: 'Новая'},
    {id: 'UP-OTHER-ROOM', building: buildings[0], room: '306', role: 'Студент', text: 'Нет интернета', status: 'Новая'},
  ].map(report => ({...report, created_at: '2026-12-11T10:00:00Z'}));
  const {sandbox, select} = createBrowser(path => {
    if (path === '/api/buildings') return Promise.resolve(jsonResponse({buildings}));
    if (path === '/api/reports?building=' + encodeURIComponent(buildings[0])) return Promise.resolve(jsonResponse({reports}));
    throw new Error(`Unexpected request: ${path}`);
  });
  await runInNewContext(serverScript, sandbox);
  select('#specialist-building').value = buildings[0];
  await select('#specialist-building').onchange();
  const markup = select('#specialist-reports').innerHTML;
  assert.equal((markup.match(/class="report-group"/g) || []).length, 3);
  assert.match(markup, /UP-NET-1, UP-NET-2, UP-NET-3/);
  assert.match(markup, /Возможные группы по месту и теме/);
  assert.match(markup, /data-delete-id="UP-PROJECTOR"/);
});

test('Pages specialist can delete a new or resolved report after confirmation', () => {
  const {sandbox, select} = createBrowser();
  const key = 'unipulse_pages_tickets_v1';
  const reports = [
    {id: 'UP-NEW', building: buildings[0], role: 'Студент', room: '203', text: 'Не работает проектор', status: 'Новая'},
    {id: 'UP-DONE', building: buildings[0], role: 'Студент', room: '203', text: 'Нет интернета', status: 'Решена'},
  ];
  const localStorage = new Map([[key, JSON.stringify(reports)]]);
  let allowed = false;
  runInNewContext(pagesScript, {
    ...sandbox,
    localStorage: {getItem: key => localStorage.get(key), setItem: (key, value) => localStorage.set(key, value)},
    sessionStorage: {getItem: () => 'yes'}, confirm: () => allowed,
    setTimeout() {}, clearTimeout() {}
  });
  select('#building-filter').value = buildings[0];
  select('#building-filter').onchange();
  const tickets = select('#tickets');
  const remove = id => clickPagesTicket(tickets, id);
  remove('UP-NEW');
  assert.equal(JSON.parse(localStorage.get(key)).length, 2);
  allowed = true;
  remove('UP-NEW');
  remove('UP-DONE');
  assert.deepEqual(JSON.parse(localStorage.get(key)), []);
  assert.match(tickets.innerHTML, /Заявок пока нет/);
});

function openPages(reports, confirm = () => true, random = Math.random) {
  const {sandbox, select} = createBrowser();
  const key = 'unipulse_pages_tickets_v1';
  let stored = JSON.stringify(reports);
  runInNewContext(pagesScript, {
    ...sandbox,
    localStorage: {getItem: () => stored, setItem: (name, value) => {
      assert.equal(name, key);
      stored = value;
    }},
    sessionStorage: {getItem: () => 'yes'},
    confirm: () => confirm(items => { stored = JSON.stringify(items); }),
    Math: Object.create(Math, {random: {value: random}}),
    FormData: class {
      constructor(form) { this.fields = Object.entries(form.fields); }
      [Symbol.iterator]() { return this.fields[Symbol.iterator](); }
    },
    setTimeout() {}, clearTimeout() {}
  });
  select('#building-filter').value = buildings[0];
  select('#building-filter').onchange();
  return {select, read: () => JSON.parse(stored)};
}

function makeReport(id, text, overrides = {}) {
  return {
    id, text, building: buildings[0], room: '305', role: 'Студент',
    status: 'Новая', created_at: '2026-12-11T10:00:00Z', ...overrides
  };
}

function makeLegacyReport(id, text) {
  const report = makeReport(id, text);
  delete report.created_at;
  return report;
}

function deleteClick(id) {
  return {target: {closest: () => ({dataset: {deleteId: id}})}};
}

function clickPagesTicket(tickets, id, {status} = {}) {
  const row = [...tickets.innerHTML.matchAll(/data-ticket-row="(\d+)" data-delete-id="([^"]+)"/g)]
    .find(([, , reportId]) => reportId === id);
  assert.ok(row, `Missing ticket ${id}`);
  const dataset = status ? {ticketRow: row[1], status} : {ticketRow: row[1], deleteId: id};
  tickets.onclick({target: {closest: () => ({dataset})}});
}

function submitPagesTicket(select, text) {
  const form = select('#new-ticket');
  form.fields = {building: buildings[0], room: '305', role: 'Студент', text};
  form.reset = () => {};
  form.onsubmit({preventDefault() {}, currentTarget: form});
}

test('Pages deletion preserves unrelated changes made during confirmation', () => {
  const deleted = makeReport('UP-REMOVE', 'Не работает проектор');
  const removedElsewhere = makeReport('UP-ALREADY-DELETED', 'Не работает лифт');
  const updated = makeReport('UP-UPDATED', 'Не работает Wi-Fi');
  const added = makeReport('UP-ADDED', 'В аудитории холодно');
  const latest = [{...updated, status: 'В работе'}, added];
  const {select, read} = openPages([deleted, removedElsewhere, updated], replaceStorage => {
    replaceStorage([deleted, ...latest]);
    return true;
  });

  clickPagesTicket(select('#tickets'), deleted.id);
  assert.deepEqual(read(), latest);
});

test('Pages deletion clears the displayed lookup even after its input changes', () => {
  const deleted = makeReport('UP-REMOVE', 'Не работает проектор');
  const {select} = openPages([deleted]);
  const input = select('#ticket-id');
  const lookup = select('#lookup');
  const result = select('#lookup-result');
  input.value = deleted.id;
  lookup.onsubmit({preventDefault() {}});
  assert.match(result.innerHTML, /UP-REMOVE/);

  input.value = 'UP-OTHER';
  clickPagesTicket(select('#tickets'), deleted.id);
  assert.match(result.innerHTML, /Заявка не найдена/);
  assert.equal(input.value, 'UP-OTHER');
});

test('Pages reports a rejected deletion write and lets the specialist retry', () => {
  const deleted = makeReport('UP-REMOVE', 'Не работает проектор');
  const {sandbox, select} = createBrowser();
  let stored = JSON.stringify([deleted]);
  let rejectWrite = true;
  runInNewContext(pagesScript, {
    ...sandbox,
    localStorage: {
      getItem: () => stored,
      setItem(name, value) {
        if (rejectWrite) throw Error('Storage write rejected');
        stored = value;
      }
    },
    sessionStorage: {getItem: () => 'yes'},
    confirm: () => true,
    setTimeout() {}, clearTimeout() {}
  });
  select('#building-filter').value = buildings[0];
  select('#building-filter').onchange();
  select('#ticket-id').value = deleted.id;
  select('#lookup').onsubmit({preventDefault() {}});
  const tickets = select('#tickets');

  clickPagesTicket(tickets, deleted.id);
  assert.deepEqual(JSON.parse(stored), [deleted]);
  assert.match(tickets.innerHTML, /UP-REMOVE/);
  assert.match(select('#lookup-result').innerHTML, /UP-REMOVE/);
  assert.match(select('#message').textContent, /Не удалось удалить заявку/);

  rejectWrite = false;
  clickPagesTicket(tickets, deleted.id);
  assert.deepEqual(JSON.parse(stored), []);
  assert.doesNotMatch(tickets.innerHTML, /UP-REMOVE/);
  assert.match(select('#lookup-result').innerHTML, /Заявка не найдена/);
});

test('new Pages reports retain the dates needed to group related submissions', () => {
  const {select, read} = openPages([]);
  submitPagesTicket(select, 'В аудитории нет интернета');
  submitPagesTicket(select, 'Не работает Wi-Fi');
  select('#refresh').onclick();

  const reports = read();
  assert.equal(reports.length, 2);
  assert.ok(reports.every(report => Number.isFinite(Date.parse(report.created_at))));
  const markup = select('#tickets').innerHTML;
  assert.equal((markup.match(/class="report-group"/g) || []).length, 1);
  assert.match(markup, /ВОЗМОЖНАЯ ОБЩАЯ ПРОБЛЕМА/);
});

test('Pages retries occupied IDs and lets specialists act on the selected legacy duplicate', () => {
  const id = 'UP-80000000';
  const older = makeReport(id, 'В аудитории холодно', {created_at: '2026-12-11T09:00:00Z'});
  const newer = makeReport(id, 'Не работает проектор');
  const draws = [0.5, 0.75];
  const {select, read} = openPages([older, newer], () => true, () => {
    assert.ok(draws.length, 'Unexpected extra ID draw');
    return draws.shift();
  });
  submitPagesTicket(select, 'Двери лифта не открываются');
  const created = read()[2];
  assert.equal(created.id, 'UP-C0000000');

  select('#refresh').onclick();
  const tickets = select('#tickets');
  assert.ok(tickets.innerHTML.indexOf(newer.text) < tickets.innerHTML.indexOf(older.text));
  clickPagesTicket(tickets, id, {status: 'В работе'});
  assert.deepEqual(read(), [older, {...newer, status: 'В работе'}, created]);
  clickPagesTicket(tickets, id);
  assert.deepEqual(read(), [older, created]);
  assert.match(tickets.innerHTML, /В аудитории холодно/);
  assert.doesNotMatch(tickets.innerHTML, /Не работает проектор/);
});

test('Pages acts on the rendered occurrence of identical undated legacy reports', () => {
  const duplicate = makeLegacyReport('UP-DUPLICATE', 'В аудитории холодно');
  const between = makeLegacyReport('UP-BETWEEN', 'Не работает проектор');
  const {select, read} = openPages([duplicate, between, duplicate]);
  const tickets = select('#tickets');
  assert.ok(tickets.innerHTML.indexOf(duplicate.id) < tickets.innerHTML.indexOf(between.id));

  clickPagesTicket(tickets, duplicate.id, {status: 'В работе'});
  assert.deepEqual(read(), [duplicate, between, {...duplicate, status: 'В работе'}]);
  clickPagesTicket(tickets, duplicate.id);
  assert.deepEqual(read(), [duplicate, between]);
});

test('Pages leaves legacy duplicates intact if the selected occurrence becomes ambiguous', () => {
  const duplicate = makeLegacyReport('UP-DUPLICATE', 'В аудитории холодно');
  const between = makeLegacyReport('UP-BETWEEN', 'Не работает проектор');
  const latest = [between, duplicate];
  const {select, read} = openPages([duplicate, between, duplicate], replaceStorage => {
    replaceStorage(latest);
    return true;
  });

  clickPagesTicket(select('#tickets'), duplicate.id);
  assert.deepEqual(read(), latest);
  assert.match(select('#message').textContent, /Не удалось найти выбранную заявку/);
});

test('server board deletion clears the displayed lookup even after its input changes', async () => {
  const deleted = makeReport('UP-REMOVE', 'Не работает проектор');
  let reports = [deleted];
  const {sandbox, select} = createBrowser((path, options) => {
    if (path === '/api/buildings') return Promise.resolve(jsonResponse({buildings}));
    if (path.startsWith('/api/reports?building=')) return Promise.resolve(jsonResponse({reports}));
    assert.equal(path, '/api/reports/UP-REMOVE');
    if (options?.method === 'DELETE') {
      reports = [];
      return Promise.resolve(jsonResponse({deleted: true, id: deleted.id}));
    }
    return Promise.resolve(jsonResponse(deleted));
  });
  sandbox.window = {confirm: () => true};
  await runInNewContext(serverScript, sandbox);
  const input = select('#lookup-id');
  const lookup = select('#lookup-form');
  const result = select('#lookup-result');
  input.value = deleted.id;
  await lookup.onsubmit({preventDefault() {}});
  assert.match(result.innerHTML, /UP-REMOVE/);

  input.value = 'UP-OTHER';
  await select('#specialist-reports').onclick(deleteClick(deleted.id));
  assert.match(result.textContent ?? '', /Заявка не найдена/);
  assert.equal(input.value, 'UP-OTHER');
});

test('server board replaces an older lookup result when it deletes the pending lookup target', async () => {
  const deleted = makeReport('UP-REMOVE', 'Не работает проектор');
  const previous = makeReport('UP-KEEP', 'Не работает лифт');
  let completeDeletion;
  let completeLookup;
  const {sandbox, select} = createBrowser((path, options) => {
    if (path === '/api/buildings') return Promise.resolve(jsonResponse({buildings}));
    if (path === '/api/reports/UP-KEEP') return Promise.resolve(jsonResponse(previous));
    assert.equal(path, '/api/reports/UP-REMOVE');
    if (options?.method === 'DELETE') return new Promise(resolve => { completeDeletion = resolve; });
    return new Promise(resolve => { completeLookup = resolve; });
  });
  sandbox.window = {confirm: () => true};
  await runInNewContext(serverScript, sandbox);

  const input = select('#lookup-id');
  const lookup = select('#lookup-form');
  const result = select('#lookup-result');
  input.value = previous.id;
  await lookup.onsubmit({preventDefault() {}});
  assert.match(result.innerHTML, /UP-KEEP/);
  const deletion = select('#specialist-reports').onclick(deleteClick(deleted.id));
  input.value = deleted.id;
  const pendingLookup = lookup.onsubmit({preventDefault() {}});
  completeDeletion(jsonResponse({deleted: true, id: deleted.id}));
  await deletion;
  assert.equal(result.textContent, 'Заявка не найдена');
  completeLookup(jsonResponse(deleted));
  await pendingLookup;
  assert.equal(result.textContent, 'Заявка не найдена');
});

for (const method of ['DELETE', 'PATCH']) {
  test(`server board reconciles an already deleted card after ${method} and ignores its pending lookup`, async () => {
    const deleted = makeReport('UP-REMOVE', 'Не работает проектор');
    const remaining = makeReport('UP-KEEP', 'Не работает лифт');
    let reports = [deleted, remaining];
    let completedLookup = false;
    let resolvePendingLookup;
    const {sandbox, select} = createBrowser((path, options) => {
      if (path === '/api/buildings') return Promise.resolve(jsonResponse({buildings}));
      if (path.startsWith('/api/reports?building=')) return Promise.resolve(jsonResponse({reports}));
      assert.equal(path, '/api/reports/UP-REMOVE');
      if (options?.method === method) {
        return Promise.resolve(jsonResponse({error: 'Заявка не найдена'}, 404));
      }
      if (completedLookup) return new Promise(resolve => { resolvePendingLookup = resolve; });
      completedLookup = true;
      return Promise.resolve(jsonResponse(deleted));
    });
    sandbox.window = {confirm: () => true};
    await runInNewContext(serverScript, sandbox);
    select('#specialist-building').value = buildings[0];
    await select('#specialist-building').onchange();
    const board = select('#specialist-reports');
    const input = select('#lookup-id');
    const lookup = select('#lookup-form');
    const result = select('#lookup-result');
    input.value = deleted.id;
    await lookup.onsubmit({preventDefault() {}});
    const pendingLookup = lookup.onsubmit({preventDefault() {}});
    assert.match(board.innerHTML, /UP-REMOVE/);
    assert.match(result.innerHTML, /UP-REMOVE/);

    reports = [remaining];
    const action = method === 'DELETE' ? deleteClick(deleted.id) : {
      target: {closest: selector => selector === 'button[data-report-id]'
        ? {dataset: {reportId: deleted.id, status: 'В работе'}}
        : null}
    };
    await board.onclick(action);
    assert.doesNotMatch(board.innerHTML, /UP-REMOVE/);
    assert.match(board.innerHTML, /UP-KEEP/);
    assert.equal(select('#specialist-count').textContent, '1 заявка');
    assert.equal(result.textContent, 'Заявка не найдена');
    resolvePendingLookup(jsonResponse(deleted));
    await pendingLookup;
    assert.equal(result.textContent, 'Заявка не найдена');
  });
}

async function renderSpecialist(variant, reports) {
  if (variant === 'Pages') return openPages(reports).select('#tickets').innerHTML;
  const {sandbox, select} = createBrowser(path => Promise.resolve(jsonResponse(
    path === '/api/buildings' ? {buildings} : {reports}
  )));
  await runInNewContext(serverScript, sandbox);
  select('#specialist-building').value = buildings[0];
  await select('#specialist-building').onchange();
  return select('#specialist-reports').innerHTML;
}

function specialistGroups(markup) {
  return [...markup.matchAll(/<section class="report-group">([\s\S]*?)<\/section>/g)]
    .map(([, group]) => [...group.matchAll(/data-delete-id="([^"]+)"/g)].map(([, id]) => id).sort());
}

for (const variant of ['server', 'Pages']) {
  test(`${variant} groups the network outage described with a colon and keeps a device issue separate`, async () => {
    const reports = [
      makeReport('UP-L03-NETWORK', 'В аудитории L03 не работает Wi-Fi: подключиться к сети не получается.', {room: 'L03'}),
      makeReport('UP-L03-UCOMPLEX', 'С компьютера в аудитории L03 не получается открыть UComplex.', {room: 'L03'}),
      makeReport('UP-L03-PHONE', 'Не работает Wi-Fi: я отключил его на телефоне.', {room: 'L03'}),
    ];
    const groups = specialistGroups(await renderSpecialist(variant, reports));
    assert.deepEqual(groups, [['UP-L03-NETWORK', 'UP-L03-UCOMPLEX'], ['UP-L03-PHONE']]);
  });

  test(`${variant} keeps reports with a conflicting named room separate`, async () => {
    const reports = [
      makeReport('UP-CONFLICT-1', 'В спортзале не работает проектор.', {room: 'Библиотека'}),
      makeReport('UP-CONFLICT-2', 'В спортзале не работает проектор.', {room: 'Библиотека'}),
      makeReport('UP-LOCAL-1', 'В библиотеке не работает Wi-Fi.', {room: 'Библиотека'}),
      makeReport('UP-LOCAL-2', 'Нет интернета.', {room: 'Библиотека'}),
    ];
    const groups = specialistGroups(await renderSpecialist(variant, reports));
    assert.deepEqual(groups.sort(), [['UP-CONFLICT-1'], ['UP-CONFLICT-2'], ['UP-LOCAL-1', 'UP-LOCAL-2']]);
  });

  test(`${variant} groups only unambiguous issues in the same room and incident window`, async () => {
    const reports = [
      makeReport('UP-LEAK-1', 'Из крана течёт вода на пол'),
      makeReport('UP-LEAK-2', 'Подтекает кран'),
      makeReport('UP-CEILING-LEAK-1', 'Из потолка капает вода на парты.'),
      makeReport('UP-CEILING-LEAK-2', 'Вода течёт с потолка на столы.'),
      makeReport('UP-BLOCKAGE', 'В туалете засор и не уходит вода'),
      makeReport('UP-NO-WATER', 'В аудитории нет воды'),
      makeReport('UP-COLD', 'В аудитории холодно'),
      makeReport('UP-HOT', 'В аудитории жарко'),
      makeReport('UP-PASSWORD', 'В UComplex отклонён пароль'),
      makeReport('UP-LAMP-WINDOW', 'Перегорела лампа у окна'),
      makeReport('UP-LAMP-DOOR', 'Перегорела лампа у входа'),
      makeReport('UP-JOURNAL', 'Wi-Fi работает, электронный журнал не открывается'),
      makeReport('UP-UCOMPLEX-WORKING-WIFI', 'Не смогли открыть UComplex, Wi-Fi работает'),
      makeReport('UP-WORKING-WIFI-1', 'UComplex не открывается, Wi-Fi работает'),
      makeReport('UP-WORKING-WIFI-2', 'UComplex не открывается, Wi-Fi работает'),
      makeReport('UP-WORKING-WIFI-CLAUSE', 'Нет интернета. Wi-Fi в аудитории 305 работает нормально, доступ закрыт на моём телефоне.'),
      makeReport('UP-WORKING-WIFI-PREFIX', 'Пропал интернет. Нормально работает Wi-Fi, проблема только на моём телефоне.'),
      makeReport('UP-CELLULAR-CLAUSE', 'Нет сети. Оператор подтвердил сбой мобильной связи.'),
      makeReport('UP-CELLULAR-1', 'Мобильный интернет не работает'),
      makeReport('UP-CELLULAR-2', 'Мобильный интернет не работает'),
      makeReport('UP-LOCAL-DISABLED', 'Нет интернета. Я выключил Wi-Fi на телефоне.'),
      makeReport('UP-LOCAL-CABLE', 'Нет интернета. Кабель от компьютера выдернут.'),
      makeReport('UP-OUTSIDE-BUILDING', 'Нет интернета. Это случилось в Третьем корпусе.'),
      makeReport('UP-INSIDE-BUILDING', 'В Главном корпусе в аудитории 305 пропал интернет.'),
      makeReport('UP-OUTSIDE-CLAUSE', 'Нет интернета. В аудитории 306 произошёл сбой, в аудитории 305 интернет работает.'),
      makeReport('UP-OUTSIDE-1', 'В аудитории 306 не работает проектор.'),
      makeReport('UP-OUTSIDE-2', 'В аудитории 306 не работает проектор.'),
      makeReport('UP-OUTSIDE-BUILDING-PROJECTOR-1', 'В Третьем корпусе не работает проектор.'),
      makeReport('UP-OUTSIDE-BUILDING-PROJECTOR-2', 'В Третьем корпусе не работает проектор.'),
      makeReport('UP-UNKNOWN-1', 'На потолке кабинета появилась трещина'),
      makeReport('UP-UNKNOWN-2', 'На потолке кабинета появилась трещина'),
      makeReport('UP-VAGUE-1', 'Не работает'),
      makeReport('UP-VAGUE-2', 'Не работает'),
      makeReport('UP-VAGUE-3', 'Посмотрите пожалуйста'),
      makeReport('UP-VAGUE-4', 'Посмотрите пожалуйста'),
      makeReport('UP-VAGUE-5', 'Здесь ничего не работает'),
      makeReport('UP-VAGUE-6', 'Здесь ничего не работает'),
      makeReport('UP-VAGUE-7', 'Ничего не работает, срочно помогите!'),
      makeReport('UP-VAGUE-8', 'Ничего не работает, срочно помогите!'),
      makeReport('UP-VAGUE-9', 'У меня ничего не работает.'),
      makeReport('UP-VAGUE-10', 'У меня ничего не работает.'),
      makeReport('UP-VAGUE-11', 'Устройство не работает'),
      makeReport('UP-VAGUE-12', 'Устройство не работает'),
      makeReport('UP-DISPLAY', 'Сломался экран телевизора'),
      makeReport('UP-DISPLAY-DUPLICATE', 'Сломался экран телевизора.'),
      makeReport('UP-WIRE', 'На столе лежит оголённый провод'),
      makeReport('UP-ELEVATOR-1', 'Лифт не работает'),
      makeReport('UP-ELEVATOR-2', 'Двери лифта не открываются', {room: 'кабинет 305', status: 'В работе'}),
      makeReport('UP-AMBIGUOUS', 'Пропал Wi-Fi и не работает лифт'),
      makeReport('UP-SPLIT-ROOM', 'Не работает проектор', {room: '12-3'}),
      makeReport('UP-PLAIN-ROOM', 'Не работает проектор', {room: '123'}),
      makeReport('UP-PROJECTOR-1', 'Не работает проектор'),
      makeReport('UP-PROJECTOR-2', 'НЕ работает  проектор.', {room: 'кабинет № 305', status: 'В работе'}),
      makeReport('UP-PROJECTOR-3', 'Не работает проектор', {room: '№ 305'}),
      makeReport('UP-PROJECTOR-4', 'Не работает проектор', {room: '305.'}),
      makeReport('UP-PROJECTOR-POWER', 'Проектор не включается'),
      makeReport('UP-PROJECTOR-POWER-PARAPHRASE', 'Не включается проектор', {status: 'Решена'}),
      makeReport('UP-PROJECTOR-SIGNAL', 'На проекторе нет изображения'),
      makeReport('UP-NET-RECENT', 'Не работает Wi-Fi'),
      makeReport('UP-NET-PREVIOUS', 'Пропал интернет', {created_at: '2026-12-10T11:00:00Z'}),
      makeReport('UP-NET-UCOMPLEX', 'Не смогли открыть UComplex'),
      makeReport('UP-NET-UNKNOWN-ROOM-1', 'Нет интернета', {room: 'Не знаю'}),
      makeReport('UP-NET-UNKNOWN-ROOM-2', 'Не работает Wi-Fi', {room: 'Не знаю'}),
      makeReport('UP-NET-UNKNOWN-ROOM-3', 'Нет интернета', {room: 'Не знаю, уточню'}),
      makeReport('UP-NET-UNKNOWN-ROOM-4', 'Не работает Wi-Fi', {room: 'Не знаю, уточню'}),
      makeReport('UP-NET-UNKNOWN-ROOM-5', 'Нет интернета', {room: 'Уточню позже'}),
      makeReport('UP-NET-UNKNOWN-ROOM-6', 'Не работает Wi-Fi', {room: 'Уточню позже'}),
      makeReport('UP-NET-UNKNOWN-ROOM-7', 'Нет интернета', {room: 'Подскажут в деканате 305'}),
      makeReport('UP-NET-UNKNOWN-ROOM-8', 'Не работает Wi-Fi', {room: 'Подскажут в деканате 305'}),
      makeReport('UP-NAMED-ROOM-1', 'Нет интернета', {room: 'Спортзал'}),
      makeReport('UP-NAMED-ROOM-2', 'Не работает Wi-Fi', {room: 'спортзал'}),
      makeReport('UP-NET-CHAINED', 'Пропал интернет', {created_at: '2026-12-09T12:00:00Z'}),
      makeReport('UP-NET-OLD', 'Не работает Wi-Fi', {created_at: '2025-01-01T10:00:00Z'}),
      makeReport('UP-NET-RESOLVED', 'Пропал интернет', {status: 'Решена'}),
      makeReport('UP-NET-UNDATED', 'Нет интернета', {created_at: undefined}),
      makeReport('UP-L03-DETAIL', 'В аудитории L03 не работает Wi-Fi. Подключиться к сети не получается.', {room: 'L03'}),
      makeReport('UP-L03-SHORT', 'Нет интернета', {room: 'L03'}),
      makeReport('UP-L03-UCOMPLEX', 'С компьютера в аудитории L03 не получается открыть UComplex.', {room: 'ауд. № L03'}),
      makeReport('UP-L03-UCOMPLEX-LOGIN', 'Я не могу войти в UComplex с компьютера в аудитории №L03.', {room: 'L03'}),
      makeReport('UP-L03-UCOMPLEX-CAUSE', 'На компьютере в аудитории L03 не получается открыть UComplex, пишет что пароль неверный.', {room: 'L03'}),
      makeReport('UP-L03-OTHER-ROOM', 'В аудитории L04 не работает Wi-Fi.', {room: 'L03'}),
      makeReport('UP-L03-WORKING-WIFI', 'Wi-Fi работает, электронный журнал не открывается.', {room: 'L03'}),
    ];
    const markup = await renderSpecialist(variant, reports);
    const groups = specialistGroups(markup);
    const grouped = groups.filter(group => group.length > 1).sort();
    assert.deepEqual(grouped, [
      ['UP-CEILING-LEAK-1', 'UP-CEILING-LEAK-2'],
      ['UP-DISPLAY', 'UP-DISPLAY-DUPLICATE'],
      ['UP-INSIDE-BUILDING', 'UP-NET-PREVIOUS', 'UP-NET-RECENT', 'UP-NET-RESOLVED', 'UP-NET-UCOMPLEX'],
      ['UP-L03-DETAIL', 'UP-L03-SHORT', 'UP-L03-UCOMPLEX', 'UP-L03-UCOMPLEX-LOGIN'],
      ['UP-NAMED-ROOM-1', 'UP-NAMED-ROOM-2'],
      ['UP-PROJECTOR-1', 'UP-PROJECTOR-2', 'UP-PROJECTOR-3', 'UP-PROJECTOR-4'],
      ['UP-PROJECTOR-POWER', 'UP-PROJECTOR-POWER-PARAPHRASE'],
      ['UP-UNKNOWN-1', 'UP-UNKNOWN-2'],
    ]);
    assert.deepEqual(groups.flat().sort(), reports.map(report => report.id).sort());
    assert.match(markup, /Общий признак:<\/b> Сообщения о потере доступа к сети или UComplex/);
    assert.match(markup, /Общий признак:<\/b> Сообщения о том, что проектор не включается/);
    assert.match(markup, /Общий признак:<\/b> Сообщения о воде, капающей или текущей с потолка/);
    assert.match(markup, /Общий признак:<\/b> Совпадает описание/);
  });
}
