const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');
const {webcrypto} = require('node:crypto');

const reportsSource = readFileSync(join(__dirname, '../docs/reports.js'), 'utf8');
const adapter = reportsSource.slice(reportsSource.indexOf('const DEMO_BUILDINGS'),
  reportsSource.indexOf('async function requestBuildingCatalog'));

function demoApi(initial = []) {
  const storage = new Map([['unipulse_pages_tickets_v1', JSON.stringify(initial)]]);
  const session = new Map();
  const store = map => ({getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key)});
  const context = {localStorage: store(storage), sessionStorage: store(session),
    URL, location: {origin: 'https://example.test'}, crypto: webcrypto};
  const request = runInNewContext(`${adapter}\nreportRequest`, context);
  return {request, reports: () => JSON.parse(storage.get('unipulse_pages_tickets_v1'))};
}

test('Pages demo supports submit, lookup, specialist status and deletion', async () => {
  const {request, reports} = demoApi();
  const input = {role: 'Студент', building: 'Третий корпус', room: '203', text: 'Не включается проектор в аудитории 203.'};
  const created = await request('/api/reports', {method: 'POST', body: JSON.stringify(input)});
  assert.match(created.id, /^UP-[A-F0-9]{8}$/);
  assert.equal((await request(`/api/reports/${created.id}`)).status, 'Новая');
  await assert.rejects(request('/api/reports?building=Третий корпус'), /Войдите как специалист/);
  await request('/api/specialist/login', {method: 'POST', body: JSON.stringify({username: 'specialist', password: 'demo2026'})});
  const visible = await request(`/api/reports?building=${encodeURIComponent(input.building)}`);
  assert.equal(visible.reports.length, 1);
  await request(`/api/reports/${created.id}`, {method: 'PATCH', body: JSON.stringify({status: 'Решена'})});
  assert.equal(reports()[0].status, 'Решена');
  await request(`/api/reports/${created.id}`, {method: 'DELETE'});
  assert.deepEqual(reports(), []);
  await assert.rejects(request(`/api/reports/${created.id}`), /Заявка не найдена/);
});

test('Pages demo retains older building reports and rejects invalid submissions', async () => {
  const old = {id: 'UP-OLD', building: 'Корпус А', room: '203', text: 'Старая заявка', status: 'Новая'};
  const {request, reports} = demoApi([old]);
  await assert.rejects(request('/api/reports', {method: 'POST', body: JSON.stringify({role: 'Студент', building: 'Корпус А', room: '203', text: 'Не работает проектор'})}), /Проверьте поля/);
  assert.equal(reports().length, 1);
  await request('/api/specialist/login', {method: 'POST', body: JSON.stringify({username: 'specialist', password: 'demo2026'})});
  assert.equal((await request('/api/reports?legacy=1')).reports[0].id, old.id);
});

test('Pages CSV analysis groups identical reports in one place', () => {
  const source = readFileSync(join(__dirname, '../docs/pages-analysis.js'), 'utf8');
  const functions = source.slice(0, source.indexOf('async function analyzeOnPages'));
  const analyze = runInNewContext(`${functions}\nbuildDemoAnalysis`, {});
  const rows = [
    {id: 'A-1', date: '2026-12-11', text: 'Проектор не включается перед занятием.', building: 'Главный корпус', room: '203'},
    {id: 'A-2', date: '2026-12-11', text: 'Проектор не включается перед занятием.', building: 'Главный корпус', room: '203'},
    {id: 'A-3', date: '2026-12-11', text: 'Проектор не включается перед занятием.', building: 'Главный корпус', room: '204'},
    {id: 'A-4', date: '2026-12-11', text: 'Проектор не включается перед занятием.', building: '', room: ''},
    {id: 'A-5', date: '2026-12-11', text: 'Проектор не включается перед занятием.', building: '', room: ''},
  ];
  const result = analyze(rows, [{name: 'Служба эксплуатации', responsibility: 'ремонт проекторов'}]);
  assert.equal(result.cards.length, 4);
  assert.equal(result.cards[0].topic, 'Инфраструктура');
  assert.deepEqual(Array.from(result.cards[0].item_ids), ['A-1', 'A-2']);
  assert.equal(result.cards[0].unit, 'Служба эксплуатации');
});

test('Pages groups repeated Wi-Fi outage wording in the same room', () => {
  const analysisSource = readFileSync(join(__dirname, '../docs/pages-analysis.js'), 'utf8');
  const functions = analysisSource.slice(0, analysisSource.indexOf('async function analyzeOnPages'));
  const analyze = runInNewContext(`${functions}\nbuildDemoAnalysis`, {});
  const rows = [
    {id: 'A-1', date: '2026-12-11', text: 'Не работает вай фай', building: 'Третий корпус', room: '203'},
    {id: 'A-2', date: '2026-12-11', text: 'Опять не работает вай фай', building: 'Третий корпус', room: '203'},
  ];
  assert.equal(analyze(rows, []).cards.length, 1);

  const start = reportsSource.indexOf('const REPORT_GROUP_WINDOW_MS');
  const end = reportsSource.indexOf('function renderReportCard', start);
  const groupReports = runInNewContext(`${reportsSource.slice(start, end)}\ngroupReports`, {});
  const reports = rows.map(row => ({...row, created_at: '2026-12-11T12:00:00Z'}));
  assert.equal(groupReports(reports).length, 1);
});

test('Pages keeps separate incidents and UComplex login problems apart', () => {
  const analysisSource = readFileSync(join(__dirname, '../docs/pages-analysis.js'), 'utf8');
  const functions = analysisSource.slice(0, analysisSource.indexOf('async function analyzeOnPages'));
  const analyze = runInNewContext(`${functions}\nbuildDemoAnalysis`, {});
  const rows = [
    {id: 'A-1', date: '2026-01-01', text: 'Не работает вай фай', building: 'Главный корпус', room: '203'},
    {id: 'A-2', date: '2026-12-11', text: 'Опять не работает вай фай', building: 'Главный корпус', room: '203'},
  ];
  assert.equal(analyze(rows, []).cards.length, 2);

  const start = reportsSource.indexOf('const REPORT_GROUP_WINDOW_MS');
  const end = reportsSource.indexOf('function renderReportCard', start);
  const groupReports = runInNewContext(`${reportsSource.slice(start, end)}\ngroupReports`, {});
  const reports = [
    {id: 'UP-WIFI', text: 'Не работает вай фай', building: 'Главный корпус', room: '203', created_at: '2026-12-11T12:00:00Z'},
    {id: 'UP-LOGIN', text: 'Не могу войти в UComplex', building: 'Главный корпус', room: '203', created_at: '2026-12-11T12:00:00Z'},
  ];
  assert.equal(groupReports(reports).length, 2);
});
