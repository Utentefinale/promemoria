'use strict';
/* Funzionalità di lavoro portate da Giornata Leggera.
   I dati vivono in `work` e vengono salvati nel vault cifrato con passkey
   insieme ai promemoria (vedi script.js). Nessuna risorsa esterna. */

const WORK_SECTIONS = ['oggi', 'ora', 'attesa', 'parcheggio'];
const $w = selector => document.querySelector(selector);

function workUid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function fmtDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) +
        ' · ' + d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}
function localInputValue(date) {
    const p = n => String(n).padStart(2, '0');
    return date.getFullYear() + '-' + p(date.getMonth() + 1) + '-' + p(date.getDate()) +
        'T' + p(date.getHours()) + ':' + p(date.getMinutes());
}
function workMatches(text) {
    return !searchQuery || normalizeSearchText(text).includes(normalizeSearchText(searchQuery));
}
function workMatchesCount() {
    return {
        tasks: work.tasks.filter(t => workMatches(t.title + ' ' + (t.notes || ''))).length,
        calls: work.calls.filter(c => workMatches([c.name, c.decisione, c.io, c.altri, c.aperto].join(' '))).length
    };
}

function renderWork() {
    renderBoard();
    renderCalls();
    renderChecks();
    const note = $w('#import-note');
    if (note) {
        note.hidden = !work.importedLocal;
        note.textContent = work.importedLocal
            ? 'I dati di Giornata Leggera presenti in questo browser sono stati importati nel vault cifrato. La copia locale originale non è stata cancellata.'
            : '';
    }
}

/* ---------- Attività di lavoro (Oggi / Ora / In attesa / Parcheggio) ---------- */
function activeIn(section) {
    return work.tasks.filter(t => t.section === section && !t.done);
}
function boardWarning() {
    const msgs = [];
    if (activeIn('oggi').length > 3) msgs.push('Hai ' + activeIn('oggi').length + ' priorità attive in “Oggi”: la regola è massimo 3. Sposta qualcosa in Parcheggio o In attesa.');
    if (activeIn('ora').length > 1) msgs.push('In “Ora” c’è più di un’attività attiva: tienine una sola, le altre vanno in Oggi o Parcheggio.');
    const el = $w('#board-alert');
    el.hidden = msgs.length === 0;
    el.textContent = msgs.join(' ');
}
function canEnter(section, excludeId) {
    const others = work.tasks.filter(t => t.section === section && !t.done && t.id !== excludeId);
    if (section === 'ora' && others.length >= 1) {
        alert('In “Ora” può esserci una sola attività attiva.\nCompleta o sposta prima: «' + others[0].title + '».');
        return false;
    }
    return true;
}
function renderBoard() {
    WORK_SECTIONS.forEach(section => {
        const list = $w('#list-' + section);
        if (!list) return;
        list.innerHTML = '';
        const items = work.tasks
            .filter(t => t.section === section)
            .filter(t => workMatches(t.title + ' ' + (t.notes || '')))
            .sort((a, b) => (a.done - b.done) || (a.createdAt - b.createdAt));
        items.forEach(t => list.appendChild(workTaskNode(t)));
        $w('#empty-' + section).hidden = items.length > 0;
        const active = activeIn(section).length;
        $w('#count-' + section).textContent = section === 'oggi' ? active + '/3'
            : section === 'ora' ? active + '/1'
            : String(work.tasks.filter(x => x.section === section).length);
    });
    boardWarning();
}
function workTaskNode(t) {
    const li = document.createElement('li');
    li.className = 'work-task' + (t.done ? ' done' : '');
    li.innerHTML =
        '<label class="work-check"><input type="checkbox" class="t-done"><span class="visually-hidden">Segna come completata</span></label>' +
        '<div class="work-task-body"><strong class="t-title"></strong>' +
        '<p class="t-notes"></p><small class="t-meta"></small>' +
        '<div class="work-task-actions">' +
        '<label class="move-label">Sposta <select class="t-move" aria-label="Sposta in un’altra sezione">' +
        '<option value="oggi">Oggi</option><option value="ora">Ora</option>' +
        '<option value="attesa">In attesa</option><option value="parcheggio">Parcheggio</option></select></label>' +
        '<button class="btn mini" data-act="edit" type="button">Modifica</button>' +
        '<button class="btn mini danger" data-act="del" type="button">Elimina</button>' +
        '</div></div>';
    li.querySelector('.t-title').textContent = t.title;
    const notes = li.querySelector('.t-notes');
    notes.textContent = t.notes || '';
    notes.hidden = !t.notes;
    li.querySelector('.t-meta').textContent = 'Creata ' + fmtDateTime(new Date(t.createdAt).toISOString());
    const doneBox = li.querySelector('.t-done');
    doneBox.checked = !!t.done;
    doneBox.addEventListener('change', () => {
        if (!doneBox.checked && t.section === 'ora' && !canEnter('ora', t.id)) { renderBoard(); return; }
        t.done = doneBox.checked;
        t.updatedAt = Date.now();
        t.completedAt = t.done ? Date.now() : null;
        saveTasks(); renderBoard();
    });
    const move = li.querySelector('.t-move');
    move.value = t.section;
    move.addEventListener('change', () => {
        if (!t.done && !canEnter(move.value, t.id)) { renderBoard(); return; }
        t.section = move.value; t.updatedAt = Date.now();
        saveTasks(); renderBoard();
    });
    li.querySelector('[data-act="edit"]').addEventListener('click', () => editWorkTask(t.id));
    li.querySelector('[data-act="del"]').addEventListener('click', () => {
        if (confirm('Eliminare l’attività «' + t.title + '»?')) {
            work.tasks = work.tasks.filter(x => x.id !== t.id);
            saveTasks(); renderBoard(); renderTasks();
        }
    });
    return li;
}
function editWorkTask(id) {
    const t = work.tasks.find(x => x.id === id);
    if (!t) return;
    $w('#work-task-id').value = t.id;
    $w('#work-task-title').value = t.title;
    $w('#work-task-notes').value = t.notes || '';
    $w('#work-task-section').value = t.section;
    $w('#work-task-form-title').textContent = 'Modifica attività';
    $w('#work-task-submit').textContent = 'Salva modifiche';
    $w('#work-task-cancel').hidden = false;
    showView('giornata');
    $w('#work-task-title').focus();
    $w('#work-task-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function resetWorkTaskForm() {
    $w('#work-task-form').reset();
    $w('#work-task-id').value = '';
    $w('#work-task-section').value = 'parcheggio';
    $w('#work-task-form-title').textContent = 'Aggiungi un’attività';
    $w('#work-task-submit').textContent = 'Aggiungi';
    $w('#work-task-cancel').hidden = true;
}
$w('#work-task-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = $w('#work-task-title').value.trim();
    if (!title) return;
    const section = $w('#work-task-section').value;
    const id = $w('#work-task-id').value;
    if (id) {
        const t = work.tasks.find(x => x.id === id);
        if (!t) return;
        if (!t.done && section !== t.section && !canEnter(section, id)) return;
        t.title = title;
        t.notes = $w('#work-task-notes').value.trim();
        t.section = section;
        t.updatedAt = Date.now();
    } else {
        if (!canEnter(section, null)) return;
        work.tasks.push({
            id: workUid(), title, notes: $w('#work-task-notes').value.trim(),
            section, done: false, createdAt: Date.now(), updatedAt: Date.now()
        });
    }
    saveTasks(); resetWorkTaskForm(); renderBoard(); renderTasks();
});
$w('#work-task-cancel').addEventListener('click', resetWorkTaskForm);

/* ---------- Appunti call ---------- */
function prefillCallTime() {
    if (!$w('#call-id').value) $w('#call-when').value = localInputValue(new Date());
}
function renderCalls() {
    const wrap = $w('#call-list');
    if (!wrap) return;
    wrap.innerHTML = '';
    const items = work.calls
        .filter(c => workMatches([c.name, c.decisione, c.io, c.altri, c.aperto].join(' ')))
        .sort((a, b) => String(b.when).localeCompare(String(a.when)));
    items.forEach(c => {
        const art = document.createElement('article');
        art.className = 'call-card';
        const fields = [
            ['Decisione', c.decisione], ['Io', c.io],
            ['Altri', c.altri], ['Aperto', c.aperto]
        ].filter(f => f[1]);
        art.innerHTML = '<h3>' + escapeHtml(c.name) + '</h3><time>' + escapeHtml(fmtDateTime(c.when)) + '</time>' +
            (fields.length ? '<div class="call-grid">' + fields.map(f =>
                '<div><h4>' + f[0] + '</h4><p>' + escapeHtml(f[1]) + '</p></div>').join('') + '</div>' : '') +
            '<div class="row"><button class="btn mini" type="button" data-a="e">Modifica</button>' +
            '<button class="btn mini danger" type="button" data-a="d">Elimina</button></div>';
        art.querySelector('[data-a="e"]').addEventListener('click', () => editCall(c.id));
        art.querySelector('[data-a="d"]').addEventListener('click', () => {
            if (confirm('Eliminare l’appunto della call «' + c.name + '»?')) {
                work.calls = work.calls.filter(x => x.id !== c.id);
                saveTasks(); renderCalls(); renderTasks();
            }
        });
        wrap.appendChild(art);
    });
    $w('#call-empty').hidden = items.length > 0;
}
function editCall(id) {
    const c = work.calls.find(x => x.id === id);
    if (!c) return;
    $w('#call-id').value = c.id;
    $w('#call-name').value = c.name;
    $w('#call-when').value = c.when || '';
    $w('#call-decisione').value = c.decisione || '';
    $w('#call-io').value = c.io || '';
    $w('#call-altri').value = c.altri || '';
    $w('#call-aperto').value = c.aperto || '';
    $w('#call-form-title').textContent = 'Modifica appunto call';
    $w('#call-submit').textContent = 'Salva modifiche';
    $w('#call-cancel').hidden = false;
    showView('call');
    $w('#call-name').focus();
    $w('#call-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function resetCallForm() {
    $w('#call-form').reset();
    $w('#call-id').value = '';
    $w('#call-form-title').textContent = 'Nuovo appunto call';
    $w('#call-submit').textContent = 'Salva appunto';
    $w('#call-cancel').hidden = true;
    prefillCallTime();
}
$w('#call-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = $w('#call-name').value.trim();
    if (!name) return;
    const data = {
        name,
        when: $w('#call-when').value || localInputValue(new Date()),
        decisione: $w('#call-decisione').value.trim(),
        io: $w('#call-io').value.trim(),
        altri: $w('#call-altri').value.trim(),
        aperto: $w('#call-aperto').value.trim()
    };
    const id = $w('#call-id').value;
    if (id) {
        const c = work.calls.find(x => x.id === id);
        if (c) Object.assign(c, data, { updatedAt: Date.now() });
    } else {
        work.calls.push(Object.assign({ id: workUid(), createdAt: Date.now() }, data));
    }
    saveTasks(); resetCallForm(); renderCalls(); renderTasks();
});
$w('#call-cancel').addEventListener('click', resetCallForm);
$w('#call-name').addEventListener('focus', prefillCallTime);

/* ---------- Checklist chiusura ---------- */
function renderChecks() {
    if (work.checkDate !== todayKey()) {
        work.checks = {};
        work.checkDate = todayKey();
    }
    document.querySelectorAll('[data-check]').forEach(box => {
        box.checked = !!work.checks[box.dataset.check];
        box.onchange = () => {
            work.checks[box.dataset.check] = box.checked;
            work.checkDate = todayKey();
            saveTasks();
            const total = document.querySelectorAll('[data-check]').length;
            const done = Object.values(work.checks).filter(Boolean).length;
            $w('#check-msg').textContent = done === total
                ? 'Giornata chiusa. Ora stacca davvero.'
                : 'Fatti ' + done + ' su ' + total + ' passi di chiusura.';
        };
    });
}

/* ---------- Timer pausa ---------- */
let timerSec = 300, timerLeft = 300, timerId = null;
function showTimer() {
    $w('#timer-display').textContent =
        String(Math.floor(timerLeft / 60)).padStart(2, '0') + ':' + String(timerLeft % 60).padStart(2, '0');
}
function stopTimer() {
    if (timerId) { clearInterval(timerId); timerId = null; }
    $w('#timer-start').textContent = 'Avvia';
}
document.querySelectorAll('[data-min]').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('[data-min]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        timerSec = timerLeft = parseInt(btn.dataset.min, 10) * 60;
        stopTimer(); showTimer();
        $w('#timer-msg').textContent = '';
    });
});
$w('#timer-start').addEventListener('click', () => {
    if (timerId) {
        stopTimer();
        $w('#timer-msg').textContent = 'Pausa in pausa. Riprendi quando vuoi.';
        return;
    }
    if (timerLeft <= 0) timerLeft = timerSec;
    $w('#timer-start').textContent = 'Pausa';
    timerId = setInterval(() => {
        timerLeft--; showTimer();
        if (timerLeft <= 0) {
            stopTimer();
            $w('#timer-msg').textContent = 'Pausa finita: bevi un sorso d’acqua e torna a UNA cosa sola.';
            try {
                const ctx = new (window.AudioContext || window.webkitAudioContext)();
                const o = ctx.createOscillator(), g = ctx.createGain();
                o.connect(g); g.connect(ctx.destination); o.frequency.value = 880;
                g.gain.setValueAtTime(0.12, ctx.currentTime);
                g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.7);
                o.start(); o.stop(ctx.currentTime + 0.7);
            } catch { /* audio non disponibile: solo messaggio visivo */ }
            if (navigator.vibrate) navigator.vibrate(200);
        }
    }, 1000);
});
$w('#timer-reset').addEventListener('click', () => {
    stopTimer(); timerLeft = timerSec; showTimer();
    $w('#timer-msg').textContent = '';
});

/* ---------- Esportazione per Copilot ---------- */
const SECTION_INFO = {
    oggi: { nome: 'Oggi', etichetta: 'Oggi — priorità del giorno', descrizione: 'Priorità da fare oggi (massimo 3 attive).' },
    ora: { nome: 'Ora', etichetta: 'Ora — attività in corso', descrizione: 'Una sola attività attiva in questo momento.' },
    attesa: { nome: 'In attesa', etichetta: 'In attesa — bloccate da altri', descrizione: 'Attività bloccate in attesa di altre persone o di una risposta.' },
    parcheggio: { nome: 'Parcheggio', etichetta: 'Parcheggio — idee e richieste future', descrizione: 'Cose scritte per non doverle ricordare: non sono impegni di oggi.' }
};
const QUADRANT_INFO = {
    do: 'Fai subito — urgente e importante',
    schedule: 'Pianifica — importante ma non urgente',
    delegate: 'Delega — urgente ma non importante',
    delete: 'Elimina — non urgente e non importante'
};
function isoWithOffset(date) {
    const d = date instanceof Date ? date : new Date(date);
    if (isNaN(d)) return null;
    const p = n => String(n).padStart(2, '0');
    const offMin = -d.getTimezoneOffset();
    const sign = offMin >= 0 ? '+' : '-';
    const abs = Math.abs(offMin);
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' +
        p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) +
        sign + p(Math.floor(abs / 60)) + ':' + p(abs % 60);
}
function buildCopilotData() {
    const now = new Date();
    const promemoria = [];
    Object.keys(QUADRANT_INFO).forEach(quadrant => {
        (tasks[quadrant] || []).forEach(t => promemoria.push({
            id: t.id, testo: t.text, quadrante: quadrant,
            quadranteNome: QUADRANT_INFO[quadrant],
            stato: t.completed ? 'completato' : 'aperto',
            completato: !!t.completed,
            quando: t.when || null, chi: t.who || null,
            dataCreazione: t.createdAt || null
        }));
    });
    const attivita = work.tasks.map(t => ({
        id: t.id, testo: t.title, note: t.notes || '',
        sezione: t.section,
        sezioneNome: (SECTION_INFO[t.section] || {}).etichetta || t.section,
        stato: t.done ? 'completata' : 'aperta',
        completata: !!t.done,
        dataCreazione: t.createdAt ? isoWithOffset(new Date(t.createdAt)) : null,
        dataCompletamento: t.done ? isoWithOffset(new Date(t.completedAt || t.updatedAt || t.createdAt)) : null
    }));
    const calls = work.calls.map(c => ({
        id: c.id, nomeCall: c.name,
        dataOra: c.when ? isoWithOffset(new Date(c.when)) : null,
        decisione: c.decisione || '',
        io_cosaDevoFareIo: c.io || '',
        altri_chiFaCosaEntroQuando: c.altri || '',
        aperto_cosaRestaDaChiarire: c.aperto || ''
    })).sort((a, b) => String(a.dataOra || '').localeCompare(String(b.dataOra || '')));
    const openBy = s => attivita.filter(t => t.sezione === s && !t.completata);
    let timezone = 'Europe/Rome';
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || timezone; } catch { /* fallback */ }
    return {
        schemaVersion: '2.0',
        tipoDocumento: 'Esportazione Promemoria per Microsoft Copilot',
        app: 'Promemoria',
        esportatoIl: isoWithOffset(now),
        fusoOrario: timezone,
        istruzioniPerAssistente: [
            'Rispondi usando SOLO i dati contenuti in questo file allegato: non inventare attività, date, decisioni o persone non presenti.',
            'Quando l’utente chiede quando qualcosa è stato detto o deciso, cerca nelle call (appuntiCall) e cita sempre dataOra e nomeCall.',
            'Distingui sempre aperti e completati. Per "che cosa ho da fare oggi?" elenca le attività aperte in oggi e ora e i promemoria aperti, poi segnala a parte attesa e parcheggio.',
            'Nelle call: "Io" = cosa deve fare l’utente; "Altri" = cosa devono fare altre persone ed entro quando; "Aperto" = punti ancora da chiarire.',
            'Se un’informazione non è presente nel file, dillo chiaramente invece di dedurla.'
        ],
        glossarioSezioni: SECTION_INFO,
        glossarioQuadranti: QUADRANT_INFO,
        riepilogoOggi: {
            data: todayKey(),
            prioritaOggi_aperte: openBy('oggi'),
            attivitaOra_inCorso: openBy('ora'),
            inAttesa_aperte: openBy('attesa'),
            parcheggio_aperte: openBy('parcheggio'),
            promemoriaAperti: promemoria.filter(t => !t.completato)
        },
        promemoria,
        attivita,
        appuntiCall: calls
    };
}
const COPILOT_PROMPT = 'Ho allegato l’esportazione della mia web app "Promemoria" (file JSON o Markdown) con promemoria, attività di lavoro e appunti call.\n' +
    'Usa SOLO i dati del file allegato, senza inventare nulla. Quando citi qualcosa che è stato detto o deciso in una call, indica sempre la data e il nome della call.\n' +
    'Distingui aperti e completati e le sezioni: Oggi = priorità di oggi, Ora = cosa sto facendo adesso, In attesa = bloccate da altri, Parcheggio = idee/richieste future. I promemoria sono organizzati con la matrice di Eisenhower.\n\n' +
    'Esempi di domande che potrei farti:\n' +
    '- Che cosa ho da fare oggi?\n' +
    '- Quand’è che è stato detto/deciso di fare [progetto X], e in quale call?\n' +
    '- Che cosa è in attesa, e da chi?\n' +
    '- Quali punti aperti riguardano [progetto X]?\n' +
    '- Riassumimi le decisioni prese questa settimana.\n\n' +
    'Se un’informazione non è nel file, dimmelo chiaramente.';
function downloadTextFile(filename, text, mime) {
    const blob = new Blob([text], { type: mime + ';charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function buildCopilotMarkdown() {
    const data = buildCopilotData();
    const L = [];
    L.push('# Promemoria — Esportazione per Copilot', '');
    L.push('- **Data esportazione:** ' + data.esportatoIl);
    L.push('- **Fuso orario:** ' + data.fusoOrario, '');
    L.push('> Istruzioni per l’assistente: rispondi usando solo i dati di questo file. Quando l’utente chiede quando qualcosa è stato detto/deciso, cita data e nome della call. Distingui aperti e completati.', '');
    L.push('## Riepilogo di oggi (' + data.riepilogoOggi.data + ')', '');
    const listOpen = (arr, label) => {
        L.push('- **' + label + ':** ' + (arr.length ? '' : 'nessuna'));
        arr.forEach(t => L.push('  - [ ] ' + (t.testo || '') + (t.note ? ' — ' + t.note : '')));
    };
    listOpen(data.riepilogoOggi.prioritaOggi_aperte, 'Priorità Oggi (aperte)');
    listOpen(data.riepilogoOggi.attivitaOra_inCorso, 'Ora, in corso');
    listOpen(data.riepilogoOggi.inAttesa_aperte, 'In attesa (aperte)');
    listOpen(data.riepilogoOggi.parcheggio_aperte, 'Parcheggio (aperte)');
    listOpen(data.riepilogoOggi.promemoriaAperti, 'Promemoria aperti');
    L.push('', '## Promemoria (matrice di Eisenhower)', '');
    Object.keys(QUADRANT_INFO).forEach(quadrant => {
        const items = data.promemoria.filter(t => t.quadrante === quadrant);
        L.push('### ' + QUADRANT_INFO[quadrant] + ' (' + items.length + ')', '');
        if (!items.length) L.push('Nessun promemoria.', '');
        items.forEach(t => L.push('- [' + (t.completato ? 'x' : ' ') + '] ' + t.testo));
        if (items.length) L.push('');
    });
    L.push('## Attività di lavoro per sezione', '');
    WORK_SECTIONS.forEach(section => {
        const items = data.attivita.filter(t => t.sezione === section);
        L.push('### ' + SECTION_INFO[section].etichetta + ' (' + items.length + ')', '');
        if (!items.length) L.push('Nessuna attività in questa sezione.', '');
        items.forEach(t => L.push('- [' + (t.completata ? 'x' : ' ') + '] ' + t.testo + (t.note ? ' — ' + t.note : '')));
        if (items.length) L.push('');
    });
    L.push('## Appunti call (ordine cronologico)', '');
    if (!data.appuntiCall.length) L.push('Nessun appunto call.', '');
    data.appuntiCall.forEach(call => {
        L.push('### ' + call.nomeCall + ' — ' + (call.dataOra || ''), '');
        L.push('- **Decisione:** ' + (call.decisione || '—'));
        L.push('- **Io (cosa devo fare io):** ' + (call.io_cosaDevoFareIo || '—'));
        L.push('- **Altri (chi fa cosa, entro quando):** ' + (call.altri_chiFaCosaEntroQuando || '—'));
        L.push('- **Aperto (cosa resta da chiarire):** ' + (call.aperto_cosaRestaDaChiarire || '—'), '');
    });
    return L.join('\n');
}
$w('#copilot-prompt').value = COPILOT_PROMPT;
$w('#copilot-json').addEventListener('click', () => {
    const data = buildCopilotData();
    downloadTextFile('promemoria-per-copilot-' + todayKey() + '.json', JSON.stringify(data, null, 2), 'application/json');
    $w('#copilot-msg').textContent = 'File JSON per Copilot scaricato: ' + data.promemoria.length + ' promemoria, ' + data.attivita.length + ' attività e ' + data.appuntiCall.length + ' appunti call.';
});
$w('#copilot-md').addEventListener('click', () => {
    downloadTextFile('promemoria-per-copilot-' + todayKey() + '.md', buildCopilotMarkdown(), 'text/markdown');
    $w('#copilot-msg').textContent = 'File Markdown per Copilot scaricato. Ora allegalo nella chat di Copilot e incolla il prompt.';
});
$w('#copy-prompt').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(COPILOT_PROMPT);
        $w('#copilot-msg').textContent = 'Prompt copiato: incollalo in Copilot dopo aver allegato il file esportato.';
    } catch {
        const box = $w('#copilot-prompt');
        box.removeAttribute('readonly'); box.select();
        try {
            document.execCommand('copy');
            $w('#copilot-msg').textContent = 'Prompt copiato: incollalo in Copilot dopo aver allegato il file.';
        } catch {
            $w('#copilot-msg').textContent = 'Copia automatica non riuscita: seleziona e copia manualmente il prompt nel riquadro qui sotto.';
        }
        box.setAttribute('readonly', '');
    }
});

/* ---------- Backup / import / cancellazione ---------- */
$w('#export-backup').addEventListener('click', () => {
    downloadTextFile(
        'promemoria-backup-' + todayKey() + '.json',
        JSON.stringify({ version: 2, tasks, work }, null, 2),
        'application/json'
    );
    $w('#data-msg').textContent = 'Backup scaricato. Conservalo dove preferisci: contiene i tuoi appunti in chiaro.';
});
$w('#import-backup').addEventListener('change', event => {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
        try {
            const data = JSON.parse(String(reader.result));
            if (data.version === 2 && data.tasks && data.work) {
                if (!confirm('Importare il backup? Promemoria, attività e appunti attuali verranno sostituiti.')) return;
                tasks = data.tasks;
                work = normalizeWork(data.work);
                work.importedLocal = true;
            } else if (Array.isArray(data.tasks) && Array.isArray(data.calls)) {
                // Backup di Giornata Leggera
                if (!confirm('Importare il backup di Giornata Leggera? Attività e appunti call attuali verranno sostituiti.')) return;
                work.tasks = data.tasks;
                work.calls = data.calls;
                work.checks = data.checks && typeof data.checks === 'object' ? data.checks : {};
                work.checkDate = todayKey();
                work.importedLocal = true;
            } else {
                throw new Error('formato');
            }
            saveTasks(); renderTasks(); renderWork();
            $w('#data-msg').textContent = 'Backup importato: ' + work.tasks.length + ' attività e ' + work.calls.length + ' appunti call.';
        } catch {
            $w('#data-msg').textContent = 'File non valido: importazione annullata, i tuoi dati sono rimasti intatti.';
        }
        event.target.value = '';
    };
    reader.readAsText(file);
});
$w('#wipe-data').addEventListener('click', () => {
    if (!confirm('Cancellare TUTTI i dati (promemoria, attività, appunti call, checklist)?')) return;
    if (!confirm('Ultima conferma: l’operazione non si può annullare. Hai un backup?')) return;
    tasks = { do: [], schedule: [], delegate: [], delete: [] };
    work = emptyWork();
    work.importedLocal = true;
    saveTasks(); renderTasks(); renderWork();
    resetWorkTaskForm(); resetCallForm();
    $w('#data-msg').textContent = 'Tutti i dati sono stati cancellati.';
});

prefillCallTime();
showTimer();
renderWork();
