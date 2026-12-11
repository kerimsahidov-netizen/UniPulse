const reportForm = document.querySelector('#report-form');
const lookupForm = document.querySelector('#lookup-form');
const buildingSelect = document.querySelector('#specialist-building');
const reportList = document.querySelector('#specialist-reports');
const specialistLoginForm = document.querySelector('#specialist-login-form');

async function loadReportBuildings() {
  try {
    const {buildings} = await reportRequest('/api/buildings');
    document.querySelector('#report-building').innerHTML = '<option value="">Выберите корпус</option>' + buildings.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
  } catch (error) {
    toast(error.message);
  }
}

function showSpecialistBoard(authenticated) {
  document.querySelector('#specialist-login-panel').hidden = authenticated;
  document.querySelector('#specialist-board').hidden = !authenticated;
}

async function checkSpecialistSession() {
  try {
    const session = await reportRequest('/api/specialist/session');
    showSpecialistBoard(session.authenticated);
    if (session.authenticated) await refreshBuildings();
  } catch (error) {
    showSpecialistBoard(false);
    toast(error.message);
  }
}

async function reportRequest(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Не удалось выполнить запрос');
  return data;
}

function reportStatusClass(status) {
  return status === 'Решена' ? 'verified' : status === 'В работе' ? '' : 'pending';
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
    success.scrollIntoView({behavior: 'smooth', block: 'nearest'});
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
});

lookupForm.addEventListener('submit', async event => {
  event.preventDefault();
  const id = document.querySelector('#lookup-id').value.trim().toUpperCase();
  const result = document.querySelector('#lookup-result');
  try {
    const report = await reportRequest(`/api/reports/${encodeURIComponent(id)}`);
    result.innerHTML = reportSummary(report);
  } catch (error) {
    result.textContent = error.message;
  }
});

async function refreshBuildings() {
  try {
    const {buildings} = await reportRequest('/api/report-buildings');
    const selected = buildingSelect.value;
    buildingSelect.innerHTML = '<option value="">Выберите корпус</option>' + buildings.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
    buildingSelect.value = buildings.includes(selected) ? selected : '';
    if (buildingSelect.value) await refreshReports();
    else reportList.innerHTML = '<div class="panel"><p>Выберите корпус, чтобы увидеть заявки.</p></div>';
  } catch (error) {
    toast(error.message);
  }
}

async function refreshReports() {
  const building = buildingSelect.value;
  if (!building) {
    reportList.innerHTML = '<div class="panel"><p>Выберите корпус, чтобы увидеть заявки.</p></div>';
    document.querySelector('#specialist-count').textContent = '';
    return;
  }
  try {
    const {reports} = await reportRequest(`/api/reports?building=${encodeURIComponent(building)}`);
    document.querySelector('#specialist-count').textContent = `${reports.length} заявок`;
    reportList.innerHTML = reports.length ? reports.map(report => `<article class="panel specialist-report">
      <div class="specialist-report-top"><b>${escapeHtml(report.id)}</b><span class="badge ${reportStatusClass(report.status)}">${escapeHtml(report.status)}</span></div>
      <p class="report-meta">${escapeHtml(report.role)} · ${escapeHtml(report.building)}, аудитория ${escapeHtml(report.room)} · ${new Date(report.created_at).toLocaleString('ru-RU')}</p>
      <p>${escapeHtml(report.text)}</p>
      <div class="specialist-actions"><button class="button secondary" data-report-id="${escapeHtml(report.id)}" data-status="В работе" ${report.status === 'В работе' ? 'disabled' : ''}>Взять в работу</button><button class="button primary" data-report-id="${escapeHtml(report.id)}" data-status="Решена" ${report.status === 'Решена' ? 'disabled' : ''}>Отметить решённой</button></div>
    </article>`).join('') : '<div class="panel"><p>В этом корпусе пока нет заявок.</p></div>';
  } catch (error) {
    toast(error.message);
  }
}

reportList.addEventListener('click', async event => {
  const button = event.target.closest('button[data-report-id]');
  if (!button) return;
  button.disabled = true;
  try {
    await reportRequest(`/api/reports/${encodeURIComponent(button.dataset.reportId)}`, {
      method: 'PATCH', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({status: button.dataset.status})
    });
    await refreshReports();
    toast('Статус заявки обновлён');
  } catch (error) {
    button.disabled = false;
    toast(error.message);
  }
});

buildingSelect.addEventListener('change', refreshReports);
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
    showSpecialistBoard(true);
    await refreshBuildings();
    toast('Вход выполнен');
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
});
document.querySelector('#specialist-logout').addEventListener('click', async () => {
  try {
    await reportRequest('/api/specialist/logout', {method: 'POST'});
    showSpecialistBoard(false);
    reportList.innerHTML = '';
    toast('Вы вышли из панели');
  } catch (error) {
    toast(error.message);
  }
});
loadReportBuildings();
