// GitHub Pages demo: deterministic browser-only grouping, without the server AI service.
function demoTopic(text) {
  const value = text.toLocaleLowerCase('ru-RU');
  if (/wi.?fi|вай.?фай|интернет|сеть|ucomplex|сайт|компьютер/.test(value)) return 'IT и связь';
  if (/проектор|свет|ламп|отоплен|лифт|вод|кран|температур/.test(value)) return 'Инфраструктура';
  if (/расписани|консультаци/.test(value)) return 'Расписание';
  if (/уборк|мусор|гряз|санузел|мыло|чистот/.test(value)) return 'Чистота';
  if (/столов|обед|питани|очеред/.test(value)) return 'Питание';
  if (/безопас|двер|замок/.test(value)) return 'Безопасность';
  return 'Другое';
}

function demoRecommendation(topic) {
  return ({
    'IT и связь': 'Проверить сеть или цифровой сервис на месте.',
    'Расписание': 'Сверить информацию с учебным отделом.',
    'Чистота': 'Проверить указанное место и передать службе уборки.',
    'Питание': 'Проверить ситуацию в столовой.',
    'Безопасность': 'Проверить сообщение и уведомить ответственное подразделение.',
    'Инфраструктура': 'Проверить оборудование или помещение на месте.',
  })[topic] || 'Проверить сообщение и назначить ответственное подразделение.';
}

function demoUnit(topic, units) {
  const hints = ({
    'IT и связь': /it|интернет|wi.?fi|сеть/i,
    'Расписание': /учеб|расписан/i,
    'Чистота': /клининг|уборк|чистот/i,
    'Питание': /столов|питани/i,
    'Безопасность': /безопасн|охран/i,
    'Инфраструктура': /эксплуатац|ремонт|оборудован/i,
  })[topic];
  return units.find(unit => hints?.test(`${unit.name} ${unit.responsibility}`))?.name || 'Назначить сотруднику';
}

function buildDemoAnalysis(rows, units) {
  const items = rows.map(row => {
    const topic = demoTopic(row.text);
    const normalized = row.text.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').replace(/\s+/g, ' ')
      .replace(/[.!?…]+$/u, '').trim();
    const networkOutage = /^(?:(?:опять|снова|повторно) +)*(?:(?:не работает|пропал|нет) +(?:wi[- ]?fi|вай[- ]?фай|интернет[а]?)|(?:wi[- ]?fi|вай[- ]?фай|интернет) +(?:не работает|пропал))$/u;
    const issueKey = networkOutage.test(normalized) ? 'network-outage' : normalized;
    return {...row, topic, issue_key: issueKey, summary: row.text,
      evidence: issueKey === 'network-outage' ? 'Потеря доступа к Wi-Fi или интернету' : 'Совпадают место и описание обращения'};
  });
  const groups = new Map();
  for (const item of items) {
    const building = item.building.trim().toLocaleLowerCase('ru-RU');
    const room = item.room.trim().toLocaleLowerCase('ru-RU');
    const key = building && room
      ? JSON.stringify([building, room, item.date, item.issue_key])
      : JSON.stringify(['unknown-place', item.id]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  let number = 0;
  const cards = [...groups.values()].map(group => {
    const first = group[0];
    const title = first.text.length > 78 ? `${first.text.slice(0, 77)}…` : first.text;
    return {
      id: `P-${++number}`, title, topic: first.topic, building: first.building,
      room: first.room, summary: first.text, issue_key: first.issue_key,
      item_ids: group.map(item => item.id), unit: demoUnit(first.topic, units),
      recommendation: demoRecommendation(first.topic), status: 'Не проверено',
      basis: group.length > 1
        ? `${first.issue_key === 'network-outage' ? 'Совпадают место, дата и признаки отсутствия сети' : 'Совпадают место, дата и текст'} ${group.length} обращений. Связь между ними требует проверки.`
        : 'Недостаточно оснований для объединения с другими обращениями.',
    };
  });
  return {items, cards, units};
}

async function analyzeOnPages() {
  const button = $('#analyze');
  button.disabled = true;
  $('#progress').hidden = false;
  $('#progress-text').textContent = 'Группируем одинаковые описания и места в браузере…';
  $('#progress-bar').style.width = '100%';
  try {
    state.data = buildDemoAnalysis(state.rows, state.units);
    state.filters = {topic: '', building: '', from: '', to: ''};
    save();
    renderDashboard();
    view('overview');
    toast('Демонстрационная группировка завершена');
  } catch (error) {
    toast(error.message || 'Не удалось обработать файлы');
  } finally {
    button.disabled = false;
    $('#progress').hidden = true;
  }
}

$('#analyze').onclick = analyzeOnPages;
