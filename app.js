(() => {
  const MONTHS_PL = [
    'Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec',
    'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'
  ];
  const MONTHS_GEN = [
    'stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca',
    'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'
  ];
  const WEEKDAYS_PL = ['Niedziela', 'Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota'];

  let password = null;
  let data = null;
  let currentDate = getEffectiveToday();
  let saveTimer = null;
  let syncTimer = null;
  let isSyncing = false;
  let objectUrls = [];
  let activeLightboxPhotoId = null;

  // Helpers
  function toISODate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getEffectiveToday() {
    const iso = toISODate(new Date());
    if (iso < '2027-01-01') return '2027-01-01';
    if (iso > '2027-12-31') return '2027-12-31';
    return iso;
  }

  function shiftDate(iso, delta) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    const next = dt.toISOString().slice(0, 10);
    if (next < '2027-01-01') return '2027-01-01';
    if (next > '2027-12-31') return '2027-12-31';
    return next;
  }

  function formatDateHuman(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return {
      weekday: WEEKDAYS_PL[dt.getDay()],
      full: `${d} ${MONTHS_GEN[m - 1]} ${y}`
    };
  }

  function formatShortDate(iso) {
    const [, m, d] = iso.split('-');
    return `${d}.${m}`;
  }

  function uid() {
    return (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`);
  }

  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function ensureDay(date) {
    if (!data.days[date]) {
      data.days[date] = {
        note: '',
        noteUpdatedAt: '',
        checks: {},
        checksUpdatedAt: {},
        photos: []
      };
    }
    return data.days[date];
  }

  function getActiveHabitsForDate(date) {
    return data.habits
      .filter(h => h.startDate <= date && (!h.endDate || date <= h.endDate))
      .sort((a, b) => (a.startDate || '').localeCompare(b.startDate || '') || a.name.localeCompare(b.name));
  }

  // Persistence
  async function persistLocal() {
    if (!password || !data) return;
    data.updatedAt = new Date().toISOString();
    const enc = await CryptoBox.encryptJSON(data, password);
    await LocalStore.setKV('db_enc', enc);
    const ind = document.getElementById('save-indicator');
    ind.textContent = 'Zapisano lokalnie';
    scheduleSync();
  }

  function scheduleSave() {
    document.getElementById('save-indicator').textContent = 'Zapisywanie...';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => persistLocal(), 350);
  }

  function scheduleSync() {
    if (!OneDriveSync.isConfigured() || !OneDriveSync.isSignedIn() || !navigator.onLine) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncWithOneDrive(false), 1800);
  }

  function setSyncPill(state, label) {
    const pill = document.getElementById('sync-pill');
    pill.className = `sync-pill ${state}`;
    document.getElementById('sync-label').textContent = label;
  }

  // OneDrive Sync
  async function syncWithOneDrive(manual = false) {
    if (isSyncing || !password || !data) return;
    if (!OneDriveSync.isConfigured()) {
      setSyncPill('offline', 'Lokalnie');
      if (manual) openSettings();
      return;
    }
    if (!navigator.onLine) {
      setSyncPill('offline', 'Offline');
      if (manual) toast('Brak internetu — zapisano lokalnie');
      return;
    }
    if (!OneDriveSync.isSignedIn()) {
      setSyncPill('auth-needed', 'Zaloguj');
      if (manual) OneDriveSync.login();
      return;
    }

    isSyncing = true;
    setSyncPill('syncing', 'Sync...');

    try {
      const baseNotesMap = (await LocalStore.getKV('base_notes')) || {};
      const remoteEnc = await OneDriveSync.downloadFile('/db.enc');

      if (remoteEnc) {
        let remoteData;
        try {
          remoteData = await CryptoBox.decryptJSON(remoteEnc, password);
        } catch {
          setSyncPill('error', 'Złe hasło');
          toast('Hasło nie pasuje do pliku na OneDrive!');
          isSyncing = false;
          return;
        }
        data = LocalStore.mergeDatabases(data, remoteData, baseNotesMap);
      }

      // Upload merged encrypted DB
      const mergedEnc = await CryptoBox.encryptJSON(data, password);
      await LocalStore.setKV('db_enc', mergedEnc);
      await OneDriveSync.uploadFile('/db.enc', mergedEnc);

      // Update baseNotesMap for future 3-way conflict merges
      const newBaseNotes = {};
      for (const [dt, dayObj] of Object.entries(data.days || {})) {
        newBaseNotes[dt] = dayObj.note || '';
      }
      await LocalStore.setKV('base_notes', newBaseNotes);

      // Upload unsynced encrypted photos
      const unsynced = await LocalStore.getUnsyncedPhotos();
      for (const p of unsynced) {
        await OneDriveSync.uploadFile(`/photos/${p.id}.enc`, p.encBuffer);
        await LocalStore.setPhoto(p.id, p.encBuffer, true);
      }

      setSyncPill('synced', 'OneDrive OK');
      if (manual) toast('Zsynchronizowano z OneDrive');
      renderCurrentView();
    } catch (err) {
      if (err && err.message === 'AUTH_REQUIRED') {
        setSyncPill('auth-needed', 'Odśwież');
        if (manual) OneDriveSync.login();
      } else {
        console.error(err);
        setSyncPill('error', 'Błąd sync');
        if (manual) toast('Błąd synchronizacji: ' + err.message);
      }
    } finally {
      isSyncing = false;
    }
  }

  // Image compression (fast & mobile friendly)
  function compressImage(file, maxDim = 1600, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          blob => {
            if (!blob) return reject(new Error('Błąd kompresji'));
            blob.arrayBuffer().then(resolve).catch(reject);
          },
          'image/jpeg',
          quality
        );
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Nie udało się wczytać obrazu'));
      };
      img.src = url;
    });
  }

  async function loadPhotoBlobUrl(photoId) {
    let rec = await LocalStore.getPhoto(photoId);
    if (!rec && OneDriveSync.isSignedIn() && navigator.onLine) {
      try {
        const encBuf = await OneDriveSync.downloadFile(`/photos/${photoId}.enc`);
        if (encBuf) {
          await LocalStore.setPhoto(photoId, encBuf, true);
          rec = { id: photoId, encBuffer: encBuf, synced: true };
        }
      } catch (e) {
        console.warn('Photo download failed:', e);
      }
    }
    if (!rec) return null;
    const plainBuf = await CryptoBox.decryptBytes(rec.encBuffer, password);
    const blob = new Blob([plainBuf], { type: 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    objectUrls.push(url);
    return url;
  }

  function clearObjectUrls() {
    for (const u of objectUrls) URL.revokeObjectURL(u);
    objectUrls = [];
  }

  // Rendering: VIEW DAY
  async function renderDay() {
    clearObjectUrls();
    const { weekday, full } = formatDateHuman(currentDate);
    document.getElementById('date-weekday').textContent = weekday;
    document.getElementById('date-full').textContent = full;
    document.getElementById('date-picker').value = currentDate;

    const day = ensureDay(currentDate);
    const noteEl = document.getElementById('day-note');
    if (noteEl.value !== (day.note || '')) {
      noteEl.value = day.note || '';
    }
    document.getElementById('save-indicator').textContent = '';

    // Checklist
    const habits = getActiveHabitsForDate(currentDate);
    const listEl = document.getElementById('day-checklist');
    listEl.innerHTML = '';
    let doneCount = 0;

    if (habits.length === 0) {
      listEl.innerHTML = '<div class="muted small">Brak punktów checklisty na ten dzień. Dodaj je w zakładce Słownik.</div>';
    } else {
      for (const h of habits) {
        const checked = Boolean(day.checks && day.checks[h.id]);
        if (checked) doneCount++;
        const row = document.createElement('label');
        row.className = `check-item${checked ? ' done' : ''}`;
        row.innerHTML = `
          <input type="checkbox" ${checked ? 'checked' : ''} />
          <span class="item-text"></span>
        `;
        row.querySelector('.item-text').textContent = h.name;
        row.querySelector('input').addEventListener('change', (e) => {
          day.checks[h.id] = e.target.checked;
          day.checksUpdatedAt[h.id] = new Date().toISOString();
          renderDay();
          persistLocal();
        });
        listEl.appendChild(row);
      }
    }
    document.getElementById('checklist-progress').textContent = `${doneCount}/${habits.length}`;

    // One-off Tasks (including overdue carried forward!)
    const tasksEl = document.getElementById('day-tasks');
    tasksEl.innerHTML = '';
    const visibleTasks = data.tasks.filter(t =>
      !t.deleted &&
      t.assignedDate <= currentDate &&
      (t.completedDate === null || t.completedDate === currentDate)
    ).sort((a, b) => {
      const aDone = a.completedDate === currentDate ? 1 : 0;
      const bDone = b.completedDate === currentDate ? 1 : 0;
      return aDone - bDone || a.assignedDate.localeCompare(b.assignedDate);
    });

    if (visibleTasks.length === 0) {
      tasksEl.innerHTML = '<div class="muted small">Brak zadań na ten dzień.</div>';
    } else {
      for (const t of visibleTasks) {
        const isDone = t.completedDate === currentDate;
        const isOverdue = !isDone && t.assignedDate < currentDate;
        const row = document.createElement('div');
        row.className = `check-item${isDone ? ' done' : ''}`;
        row.innerHTML = `
          <input type="checkbox" ${isDone ? 'checked' : ''} />
          <span class="item-text"></span>
          ${isOverdue ? `<span class="overdue-tag">z ${formatShortDate(t.assignedDate)}</span>` : ''}
          <button class="icon-btn tiny" title="Usuń zadanie">✕</button>
        `;
        row.querySelector('.item-text').textContent = t.title;
        row.querySelector('input').addEventListener('change', (e) => {
          t.completedDate = e.target.checked ? currentDate : null;
          t.updatedAt = new Date().toISOString();
          renderDay();
          persistLocal();
        });
        row.querySelector('button').addEventListener('click', () => {
          t.deleted = true;
          t.updatedAt = new Date().toISOString();
          renderDay();
          persistLocal();
        });
        tasksEl.appendChild(row);
      }
    }

    // Photos
    const activePhotos = (day.photos || []).filter(p => !p.deleted);
    document.getElementById('photo-count').textContent = activePhotos.length;
    const grid = document.getElementById('photo-grid');
    grid.innerHTML = '';

    for (const p of activePhotos) {
      const cell = document.createElement('div');
      cell.className = 'photo-thumb';
      cell.innerHTML = '<div class="photo-loading">...</div>';
      grid.appendChild(cell);

      loadPhotoBlobUrl(p.id).then(url => {
        if (!url) {
          cell.innerHTML = '<div class="photo-loading">Offline</div>';
          return;
        }
        cell.innerHTML = '';
        const img = document.createElement('img');
        img.src = url;
        img.alt = p.name || 'Zdjęcie';
        cell.appendChild(img);
        cell.onclick = () => openLightbox(p.id, url, p.name || currentDate);
      });
    }
  }

  // Rendering: VIEW DICTIONARY
  function renderDictionary() {
    const activeEl = document.getElementById('active-habits-list');
    const closedEl = document.getElementById('closed-habits-list');
    activeEl.innerHTML = '';
    closedEl.innerHTML = '';

    const active = data.habits.filter(h => !h.endDate).sort((a, b) => a.startDate.localeCompare(b.startDate));
    const closed = data.habits.filter(h => Boolean(h.endDate)).sort((a, b) => (b.endDate || '').localeCompare(a.endDate || ''));

    if (active.length === 0) {
      activeEl.innerHTML = '<div class="muted small">Brak aktywnych punktów. Dodaj pierwszy powyżej.</div>';
    } else {
      for (const h of active) {
        const row = document.createElement('div');
        row.className = 'dict-item';
        row.innerHTML = `
          <div class="dict-info">
            <div class="dict-name"></div>
            <div class="dict-meta">Od ${h.startDate}</div>
          </div>
          <div class="item-actions">
            <button class="btn-secondary small rename-btn">Edytuj</button>
            <button class="btn-danger small close-btn">Zakończ</button>
          </div>
        `;
        row.querySelector('.dict-name').textContent = h.name;
        row.querySelector('.rename-btn').onclick = () => {
          const next = prompt('Nowa nazwa (zaktualizuje się też wstecz):', h.name);
          if (next && next.trim()) {
            h.name = next.trim();
            h.updatedAt = new Date().toISOString();
            renderDictionary();
            persistLocal();
          }
        };
        row.querySelector('.close-btn').onclick = () => {
          if (!confirm(`Zamknąć "${h.name}"? Zniknie ze wszystkich kolejnych dni.`)) return;
          h.endDate = getEffectiveToday();
          h.updatedAt = new Date().toISOString();
          renderDictionary();
          persistLocal();
        };
        activeEl.appendChild(row);
      }
    }

    if (closed.length === 0) {
      closedEl.innerHTML = '<div class="muted small">Brak zamkniętych celów.</div>';
    } else {
      for (const h of closed) {
        const row = document.createElement('div');
        row.className = 'dict-item';
        row.innerHTML = `
          <div class="dict-info">
            <div class="dict-name muted"></div>
            <div class="dict-meta">${h.startDate} → ${h.endDate}</div>
          </div>
          <button class="btn-ghost small reopen-btn">Wznów</button>
        `;
        row.querySelector('.dict-name').textContent = h.name;
        row.querySelector('.reopen-btn').onclick = () => {
          h.endDate = null;
          h.updatedAt = new Date().toISOString();
          renderDictionary();
          persistLocal();
        };
        closedEl.appendChild(row);
      }
    }
  }

  // Rendering: VIEW SUMMARY
  function renderSummary() {
    // KPIs across 2027
    let entriesCount = 0;
    let photosCount = 0;
    let totalPossibleChecks = 0;
    let totalDoneChecks = 0;
    let currentStreak = 0;
    let maxStreak = 0;

    const today = getEffectiveToday();
    let d = '2027-01-01';
    while (d <= '2027-12-31') {
      const day = data.days[d];
      const hasNote = Boolean(day && day.note && day.note.trim());
      const activePhotos = day ? (day.photos || []).filter(p => !p.deleted).length : 0;
      if (hasNote) entriesCount++;
      photosCount += activePhotos;

      if (d <= today) {
        const habits = getActiveHabitsForDate(d);
        if (habits.length > 0) {
          totalPossibleChecks += habits.length;
          const doneToday = habits.filter(h => day && day.checks && day.checks[h.id]).length;
          totalDoneChecks += doneToday;
        }
        if (hasNote || activePhotos > 0) {
          currentStreak++;
          if (currentStreak > maxStreak) maxStreak = currentStreak;
        } else {
          currentStreak = 0;
        }
      }
      if (d === '2027-12-31') break;
      d = shiftDate(d, 1);
    }

    document.getElementById('kpi-entries').textContent = entriesCount;
    document.getElementById('kpi-photos').textContent = photosCount;
    document.getElementById('kpi-checklist-avg').textContent =
      totalPossibleChecks > 0 ? `${Math.round((totalDoneChecks / totalPossibleChecks) * 100)}%` : '0%';
    document.getElementById('kpi-streak').textContent = maxStreak;

    renderCalendarMonth();
    renderHabitStats();
  }

  function renderCalendarMonth() {
    const sel = document.getElementById('cal-month-select');
    if (sel.options.length === 0) {
      MONTHS_PL.forEach((name, idx) => {
        const opt = document.createElement('option');
        opt.value = idx;
        opt.textContent = `${name} 2027`;
        sel.appendChild(opt);
      });
      sel.value = Number(currentDate.slice(5, 7)) - 1;
    }
    const month = Number(sel.value);
    const grid = document.getElementById('calendar-grid');
    grid.innerHTML = '';

    const firstDay = new Date(2027, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7; // Mon=0
    const daysInMonth = new Date(2027, month + 1, 0).getDate();

    for (let i = 0; i < startOffset; i++) {
      const empty = document.createElement('div');
      empty.className = 'cal-cell empty';
      grid.appendChild(empty);
    }

    for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
      const iso = `2027-${String(month + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
      const day = data.days[iso];
      const habits = getActiveHabitsForDate(iso);
      const done = habits.filter(h => day && day.checks && day.checks[h.id]).length;
      const ratio = habits.length > 0 ? done / habits.length : 0;

      let lvl = '';
      if (ratio >= 1 && habits.length > 0) lvl = 'l3';
      else if (ratio >= 0.5) lvl = 'l2';
      else if (ratio > 0) lvl = 'l1';

      const hasEntry = Boolean(
        day && ((day.note && day.note.trim()) || (day.photos || []).some(p => !p.deleted))
      );

      const cell = document.createElement('div');
      cell.className = `cal-cell ${lvl}${iso === currentDate ? ' selected' : ''}`;
      cell.innerHTML = `<span>${dayNum}</span>${hasEntry ? '<i class="entry-dot"></i>' : ''}`;
      cell.onclick = () => {
        currentDate = iso;
        switchView('day');
      };
      grid.appendChild(cell);
    }
  }

  function renderHabitStats() {
    const container = document.getElementById('habit-stats-list');
    container.innerHTML = '';
    if (data.habits.length === 0) {
      container.innerHTML = '<div class="muted small">Dodaj nawyki w Słowniku, aby widzieć statystyki.</div>';
      return;
    }

    const today = getEffectiveToday();
    for (const h of data.habits) {
      const end = h.endDate && h.endDate < today ? h.endDate : today;
      let total = 0;
      let done = 0;
      if (h.startDate <= end) {
        let d = h.startDate;
        while (d <= end) {
          total++;
          if (data.days[d] && data.days[d].checks && data.days[d].checks[h.id]) done++;
          if (d === '2027-12-31') break;
          d = shiftDate(d, 1);
        }
      }
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      const row = document.createElement('div');
      row.className = 'stat-row';
      row.innerHTML = `
        <div class="stat-top">
          <span></span>
          <span class="muted">${done}/${total} (${pct}%)</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
      `;
      row.querySelector('.stat-top span').textContent = h.name + (h.endDate ? ' (zamknięty)' : '');
      container.appendChild(row);
    }
  }

  function runSearch(query) {
    const resEl = document.getElementById('search-results');
    const q = query.trim().toLowerCase();
    resEl.innerHTML = '';
    if (q.length < 2) return;

    const hits = [];
    for (const [date, day] of Object.entries(data.days || {})) {
      if (day.note && day.note.toLowerCase().includes(q)) {
        hits.push({ date, text: day.note });
      }
    }
    for (const t of data.tasks || []) {
      if (!t.deleted && t.title.toLowerCase().includes(q)) {
        hits.push({ date: t.completedDate || t.assignedDate, text: `Zadanie: ${t.title}` });
      }
    }
    hits.sort((a, b) => b.date.localeCompare(a.date));

    if (hits.length === 0) {
      resEl.innerHTML = '<div class="muted small">Brak wyników.</div>';
      return;
    }

    for (const hit of hits.slice(0, 30)) {
      const div = document.createElement('div');
      div.className = 'search-hit';
      div.innerHTML = `<div class="search-hit-date">${hit.date}</div><div class="search-hit-snippet"></div>`;
      div.querySelector('.search-hit-snippet').textContent = hit.text.slice(0, 140);
      div.onclick = () => {
        currentDate = hit.date;
        switchView('day');
      };
      resEl.appendChild(div);
    }
  }

  // Navigation
  let activeView = 'day';
  function switchView(view) {
    activeView = view;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.getElementById(`view-${view}`).classList.add('active');
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    renderCurrentView();
  }

  function renderCurrentView() {
    if (!data) return;
    if (activeView === 'day') renderDay();
    else if (activeView === 'dict') renderDictionary();
    else if (activeView === 'summary') renderSummary();
  }

  // Lightbox
  function openLightbox(photoId, url, caption) {
    activeLightboxPhotoId = photoId;
    document.getElementById('lightbox-img').src = url;
    document.getElementById('lightbox-caption').textContent = caption;
    document.getElementById('photo-modal').classList.remove('hidden');
  }

  // Settings modal
  function openSettings() {
    document.getElementById('onedrive-client-id').value = OneDriveSync.getClientId();
    document.getElementById('settings-remember-pw').checked = Boolean(localStorage.getItem('dz27_pw'));
    const statusText = document.getElementById('onedrive-status-text');
    const logoutBtn = document.getElementById('onedrive-logout-btn');
    if (OneDriveSync.isSignedIn()) {
      statusText.textContent = `Połączono jako: ${OneDriveSync.getAccountEmail()} (folder Apps/Dziennik2027)`;
      logoutBtn.classList.remove('hidden');
    } else if (OneDriveSync.isConfigured()) {
      statusText.textContent = 'Client ID zapisany — kliknij „Połącz / Zaloguj”.';
      logoutBtn.classList.add('hidden');
    } else {
      statusText.textContent = 'Nie skonfigurowano Client ID (działasz w trybie lokalnym).';
      logoutBtn.classList.add('hidden');
    }
    document.getElementById('settings-modal').classList.remove('hidden');
  }

  // Lock screen & unlock flow
  async function showLockScreen(isSetup) {
    const screen = document.getElementById('lock-screen');
    const title = document.getElementById('lock-title');
    const sub = document.getElementById('lock-subtitle');
    const confirmInput = document.getElementById('lock-password-confirm');
    const submitBtn = document.getElementById('lock-submit');
    const errEl = document.getElementById('lock-error');

    errEl.classList.add('hidden');
    document.getElementById('lock-password').value = '';
    confirmInput.value = '';

    if (isSetup) {
      title.textContent = 'Ustaw hasło szyfrowania';
      sub.textContent = 'Hasło szyfruje Twoje wpisy i zdjęcia przed wysłaniem na OneDrive.';
      confirmInput.classList.remove('hidden');
      confirmInput.required = true;
      submitBtn.textContent = 'Utwórz dziennik';
    } else {
      title.textContent = 'Odblokuj Dziennik 2027';
      sub.textContent = 'Wpisz swoje hasło szyfrowania.';
      confirmInput.classList.add('hidden');
      confirmInput.required = false;
      submitBtn.textContent = 'Odblokuj';
    }
    screen.dataset.setup = isSetup ? '1' : '0';
    screen.classList.remove('hidden');
    setTimeout(() => document.getElementById('lock-password').focus(), 50);
  }

  async function unlockWithPassword(pw, remember) {
    const localEnc = await LocalStore.getKV('db_enc');
    if (localEnc) {
      data = await CryptoBox.decryptJSON(localEnc, pw);
    } else {
      data = LocalStore.createEmptyData();
      const enc = await CryptoBox.encryptJSON(data, pw);
      await LocalStore.setKV('db_enc', enc);
    }
    password = pw;
    if (remember) localStorage.setItem('dz27_pw', pw);
    else localStorage.removeItem('dz27_pw');

    document.getElementById('lock-screen').classList.add('hidden');
    renderCurrentView();
    if (OneDriveSync.isConfigured() && OneDriveSync.isSignedIn() && navigator.onLine) {
      syncWithOneDrive(false);
    } else if (OneDriveSync.isConfigured() && !OneDriveSync.isSignedIn()) {
      setSyncPill('auth-needed', 'Zaloguj');
    } else {
      setSyncPill('offline', navigator.onLine ? 'Lokalnie' : 'Offline');
    }
  }

  // Event Bindings
  function bindEvents() {
    // Lock form
    document.getElementById('lock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const isSetup = document.getElementById('lock-screen').dataset.setup === '1';
      const pw = document.getElementById('lock-password').value;
      const pw2 = document.getElementById('lock-password-confirm').value;
      const remember = document.getElementById('lock-remember').checked;
      const errEl = document.getElementById('lock-error');

      if (isSetup && pw !== pw2) {
        errEl.textContent = 'Hasła nie są takie same.';
        errEl.classList.remove('hidden');
        return;
      }
      if (pw.length < 4) {
        errEl.textContent = 'Hasło musi mieć minimum 4 znaki.';
        errEl.classList.remove('hidden');
        return;
      }
      try {
        await unlockWithPassword(pw, remember);
      } catch (err) {
        errEl.textContent = err.message || 'Błędne hasło.';
        errEl.classList.remove('hidden');
      }
    });

    // Tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Date navigation
    document.getElementById('prev-day').onclick = () => { currentDate = shiftDate(currentDate, -1); renderDay(); };
    document.getElementById('next-day').onclick = () => { currentDate = shiftDate(currentDate, 1); renderDay(); };
    document.getElementById('today-btn').onclick = () => { currentDate = getEffectiveToday(); renderDay(); };
    document.getElementById('date-display-btn').onclick = () => {
      const picker = document.getElementById('date-picker');
      if (picker.showPicker) picker.showPicker();
      else picker.click();
    };
    document.getElementById('date-picker').addEventListener('change', (e) => {
      if (e.target.value >= '2027-01-01' && e.target.value <= '2027-12-31') {
        currentDate = e.target.value;
        renderDay();
      }
    });

    // Note typing -> instant debounced save
    document.getElementById('day-note').addEventListener('input', (e) => {
      const day = ensureDay(currentDate);
      day.note = e.target.value;
      day.noteUpdatedAt = new Date().toISOString();
      scheduleSave();
    });

    // Photos upload (compressed + AES-GCM encrypted)
    document.getElementById('photo-input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const day = ensureDay(currentDate);
      toast(`Szyfrowanie ${files.length} zdj...`);
      for (const file of files) {
        try {
          const jpegBuf = await compressImage(file);
          const encBuf = await CryptoBox.encryptBytes(jpegBuf, password);
          const photoId = uid();
          await LocalStore.setPhoto(photoId, encBuf, false);
          day.photos.push({
            id: photoId,
            name: file.name || `photo-${currentDate}.jpg`,
            addedAt: new Date().toISOString(),
            deleted: false
          });
        } catch (err) {
          toast('Błąd zdjęcia: ' + err.message);
        }
      }
      e.target.value = '';
      renderDay();
      persistLocal();
    });

    // Lightbox
    document.getElementById('lightbox-close').onclick = () => {
      document.getElementById('photo-modal').classList.add('hidden');
    };
    document.getElementById('lightbox-delete').onclick = async () => {
      if (!activeLightboxPhotoId || !confirm('Usunąć to zdjęcie?')) return;
      const day = ensureDay(currentDate);
      const p = (day.photos || []).find(x => x.id === activeLightboxPhotoId);
      if (p) p.deleted = true;
      await LocalStore.deletePhoto(activeLightboxPhotoId);
      if (OneDriveSync.isSignedIn() && navigator.onLine) {
        OneDriveSync.deleteFile(`/photos/${activeLightboxPhotoId}.enc`).catch(() => {});
      }
      document.getElementById('photo-modal').classList.add('hidden');
      renderDay();
      persistLocal();
    };

    // Add task
    document.getElementById('add-task-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('new-task-input');
      const title = inp.value.trim();
      if (!title) return;
      data.tasks.push({
        id: uid(),
        title,
        assignedDate: currentDate,
        completedDate: null,
        deleted: false,
        updatedAt: new Date().toISOString()
      });
      inp.value = '';
      renderDay();
      persistLocal();
    });

    // Add habit
    document.getElementById('add-habit-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('new-habit-input');
      const name = inp.value.trim();
      if (!name) return;
      data.habits.push({
        id: uid(),
        name,
        startDate: getEffectiveToday(),
        endDate: null,
        updatedAt: new Date().toISOString()
      });
      inp.value = '';
      renderDictionary();
      persistLocal();
      toast('Dodano od ' + getEffectiveToday());
    });

    // Summary controls
    document.getElementById('cal-month-select').addEventListener('change', renderCalendarMonth);
    document.getElementById('search-input').addEventListener('input', (e) => runSearch(e.target.value));

    // Topbar & Settings
    document.getElementById('sync-pill').onclick = () => syncWithOneDrive(true);
    document.getElementById('settings-btn').onclick = openSettings;
    document.getElementById('close-settings').onclick = () => {
      document.getElementById('settings-modal').classList.add('hidden');
    };

    document.getElementById('onedrive-connect-btn').onclick = async () => {
      const cid = document.getElementById('onedrive-client-id').value.trim();
      if (!cid) return toast('Wpisz najpierw Azure Client ID');
      OneDriveSync.setClientId(cid);
      try {
        await OneDriveSync.login();
      } catch (err) {
        toast(err.message);
      }
    };
    document.getElementById('onedrive-sync-btn').onclick = () => {
      const cid = document.getElementById('onedrive-client-id').value.trim();
      if (cid) OneDriveSync.setClientId(cid);
      document.getElementById('settings-modal').classList.add('hidden');
      syncWithOneDrive(true);
    };
    document.getElementById('onedrive-logout-btn').onclick = () => OneDriveSync.logout();

    document.getElementById('settings-remember-pw').addEventListener('change', (e) => {
      if (e.target.checked && password) localStorage.setItem('dz27_pw', password);
      else localStorage.removeItem('dz27_pw');
    });

    document.getElementById('lock-now-btn').onclick = () => {
      password = null;
      data = null;
      localStorage.removeItem('dz27_pw');
      document.getElementById('settings-modal').classList.add('hidden');
      showLockScreen(false);
    };

    document.getElementById('change-pw-btn').onclick = async () => {
      const next = prompt('Wpisz nowe hasło szyfrowania (min. 4 znaki):');
      if (!next || next.length < 4) return;
      password = next;
      if (document.getElementById('settings-remember-pw').checked) {
        localStorage.setItem('dz27_pw', password);
      }
      await persistLocal();
      toast('Hasło zmienione — zsynchronizuj z OneDrive');
    };

    // Backup export / import
    document.getElementById('export-enc-btn').onclick = async () => {
      const enc = await CryptoBox.encryptJSON(data, password);
      const blob = new Blob([enc], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dziennik-2027-backup-${toISODate(new Date())}.enc`;
      a.click();
      URL.revokeObjectURL(url);
    };

    document.getElementById('import-enc-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        const imported = await CryptoBox.decryptJSON(buf, password);
        data = LocalStore.mergeDatabases(data, imported, {});
        await persistLocal();
        renderCurrentView();
        toast('Zaimportowano i scalono kopię');
      } catch (err) {
        toast('Błąd importu: ' + err.message);
      }
      e.target.value = '';
    });

    // Online/offline listeners
    window.addEventListener('online', () => syncWithOneDrive(false));
    window.addEventListener('offline', () => setSyncPill('offline', 'Offline'));
  }

  // Boot
  async function boot() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(regs => regs.forEach(r => r.unregister())).catch(() => {});
    }
    bindEvents();
    await OneDriveSync.init();

    const savedPw = localStorage.getItem('dz27_pw');
    const localEnc = await LocalStore.getKV('db_enc');

    if (savedPw && localEnc) {
      try {
        await unlockWithPassword(savedPw, true);
        return;
      } catch {
        localStorage.removeItem('dz27_pw');
      }
    }
    await showLockScreen(!localEnc);
  }

  window.addEventListener('DOMContentLoaded', boot);
})();
