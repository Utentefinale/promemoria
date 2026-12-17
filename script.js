const STORAGE_KEY = 'eisenhower-tasks';
const quadrants = ['do', 'schedule', 'delegate', 'delete'];
const WHEN_LABELS = { now: 'Ora', today: 'Oggi', tomorrow: 'Domani', weekend: 'Fine settimana', week: 'Prossima settimana' };
const WHO_LABELS = { me: 'Tu', other: 'Qualcun altro' };
let expandedTaskId = null;
let searchQuery = '';
let tasks = { do: [], schedule: [], delegate: [], delete: [] };
let work = emptyWork();

function emptyWork() {
    return { tasks: [], calls: [], checks: {}, checkDate: null, importedLocal: false };
}

function normalizeWork(value) {
    const result = emptyWork();
    if (!value || typeof value !== 'object') return result;
    if (Array.isArray(value.tasks)) result.tasks = value.tasks;
    if (Array.isArray(value.calls)) result.calls = value.calls;
    if (value.checks && typeof value.checks === 'object') result.checks = value.checks;
    result.checkDate = value.checkDate || null;
    result.importedLocal = !!value.importedLocal;
    return result;
}

let saveTimer = null;
let saving = Promise.resolve();
let revision = 0;
let savedRevision = 0;

setupEventListeners();
setupModal();
setupNavigation();
setupSearch();
setupAuth();

function setupNavigation() {
    const toggle = document.getElementById('nav-toggle');
    const scrim = document.getElementById('sidebar-scrim');
    const closeSidebar = () => {
        document.body.classList.remove('sidebar-open');
        toggle.setAttribute('aria-expanded', 'false');
        scrim.hidden = true;
    };
    toggle.addEventListener('click', () => {
        const open = document.body.classList.toggle('sidebar-open');
        toggle.setAttribute('aria-expanded', String(open));
        scrim.hidden = !open;
    });
    scrim.addEventListener('click', closeSidebar);
    document.querySelectorAll('.nav-item').forEach(item => {
        item.addEventListener('click', () => {
            showView(item.dataset.view);
            if (typeof window !== 'undefined' && window.matchMedia('(max-width: 860px)').matches) closeSidebar();
        });
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') closeSidebar();
    });
}

function showView(view) {
    document.querySelectorAll('.nav-item').forEach(item => {
        if (item.dataset.view === view) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-view-panel]').forEach(panel => {
        panel.hidden = panel.dataset.viewPanel !== view;
    });
}

function setupSearch() {
    const input = document.getElementById('search-input');
    const clear = document.getElementById('clear-search');
    input.addEventListener('input', () => {
        searchQuery = input.value.trim();
        clear.hidden = !searchQuery;
        document.body.classList.toggle('searching', !!searchQuery);
        if (searchQuery) showView('giornata');
        renderTasks();
        if (typeof renderWork === 'function') renderWork();
    });
    clear.addEventListener('click', () => {
        input.value = '';
        searchQuery = '';
        clear.hidden = true;
        document.body.classList.remove('searching');
        renderTasks();
        if (typeof renderWork === 'function') renderWork();
        input.focus();
    });
}

function normalizeSearchText(text) {
    return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('it-IT');
}

function taskMatchesSearch(task) {
    return !searchQuery || normalizeSearchText(task.text).includes(normalizeSearchText(searchQuery));
}

function setupAuth() {
    const overlay = document.getElementById('auth');
    const form = document.getElementById('auth-form');
    const username = document.getElementById('auth-username');
    const status = document.getElementById('auth-status');
    const recognized = document.getElementById('recognized-user');
    const login = document.getElementById('auth-login');
    const register = document.getElementById('auth-register');
    const lockedLogout = document.getElementById('auth-logout');
    const retry = document.getElementById('auth-retry');
    const buttons = form.querySelectorAll('button');
    let currentUser = null;
    const setBusy = busy => buttons.forEach(button => { button.disabled = busy; });
    const fail = error => { status.textContent = error.message; setBusy(false); };

    function showSession(name) {
        currentUser = name;
        recognized.hidden = !name;
        recognized.textContent = name ? `Sessione riconosciuta: ${name}. Sblocca i promemoria con la tua passkey.` : '';
        login.hidden = false;
        login.textContent = name ? 'Sblocca con passkey' : 'Accedi con passkey';
        register.hidden = !!name;
        lockedLogout.hidden = !name;
        retry.hidden = true;
    }

    async function checkSession() {
        setBusy(true);
        status.textContent = 'Verifica della sessione...';
        try {
            const session = await Auth.me();
            if (typeof session.authenticated !== 'boolean'
                || (session.authenticated && typeof session.username !== 'string')) {
                throw new Error('Risposta del server non valida.');
            }
            showSession(session.authenticated ? session.username : null);
            status.textContent = session.authenticated ? '' : 'Sessione assente o scaduta. Accedi con la tua passkey.';
        } catch (error) {
            currentUser = null;
            recognized.hidden = true;
            login.hidden = true;
            register.hidden = true;
            lockedLogout.hidden = true;
            retry.hidden = false;
            status.textContent = error.message;
        } finally {
            setBusy(false);
        }
    }

    async function enter(name) {
        status.textContent = 'Caricamento promemoria...';
        await loadTasks();
        renderTasks();
        if (typeof renderWork === 'function') renderWork();
        document.getElementById('current-user').textContent = `Accesso: ${name}`;
        overlay.hidden = true;
        document.body.classList.add('authenticated');
        status.textContent = '';
        setBusy(false);
    }

    login.addEventListener('click', async () => {
        setBusy(true);
        status.textContent = 'Conferma con la tua passkey...';
        try {
            const name = await Auth.login(!!currentUser);
            showSession(name);
            await enter(name);
        } catch (error) {
            if (error.status === 401) {
                await checkSession();
                if (currentUser) status.textContent = error.message;
            } else fail(error);
        }
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        setBusy(true);
        status.textContent = 'Creazione passkey...';
        try {
            const name = await Auth.register(username.value.trim());
            showSession(name);
            await enter(name);
        } catch (error) { fail(error); }
    });

    async function logout() {
        setBusy(true);
        const container = document.querySelector('.container');
        container.inert = true;
        document.getElementById('logout').disabled = true;
        clearTimeout(saveTimer);
        try {
            if (revision !== savedRevision && !await flushSave()) {
                throw new Error('Promemoria non salvati: riprova prima di uscire.');
            }
            await Auth.logout();
            location.reload();
        } catch (error) {
            if (overlay.hidden) {
                document.getElementById('sync-error').textContent = error.message;
                setSyncError(true);
            } else {
                fail(error);
            }
            setBusy(false);
            container.inert = false;
            document.getElementById('logout').disabled = false;
        }
    }
    lockedLogout.addEventListener('click', logout);
    document.getElementById('logout').addEventListener('click', logout);
    retry.addEventListener('click', checkSession);
    checkSession();
}

async function loadTasks() {
    const vault = await Auth.loadVault();
    if (vault) {
        if (vault.version === 2 && vault.tasks) {
            tasks = vault.tasks;
            work = normalizeWork(vault.work);
        } else {
            // Formato precedente: il vault conteneva solo i quadranti
            tasks = vault;
            work = emptyWork();
        }
    } else {
        // Prima sessione: importa i promemoria salvati localmente dalla versione precedente
        const legacy = localStorage.getItem(STORAGE_KEY);
        if (legacy) {
            tasks = JSON.parse(legacy);
            localStorage.removeItem(STORAGE_KEY);
        }
    }
    quadrants.forEach(quadrant => { if (!Array.isArray(tasks[quadrant])) tasks[quadrant] = []; });
    importLocalWorkData();
}

function importLocalWorkData() {
    // Giornata Leggera viveva sullo stesso dominio: i suoi dati locali
    // vengono importati una sola volta nel vault cifrato, senza cancellare l'originale.
    if (work.importedLocal || work.tasks.length || work.calls.length) return;
    try {
        const raw = localStorage.getItem('giornata-leggera-v1');
        if (!raw) return;
        const data = JSON.parse(raw);
        if (!Array.isArray(data.tasks) && !Array.isArray(data.calls)) return;
        work.tasks = Array.isArray(data.tasks) ? data.tasks : [];
        work.calls = Array.isArray(data.calls) ? data.calls : [];
        work.checks = data.checks && typeof data.checks === 'object' ? data.checks : {};
        work.checkDate = data.checkDate || null;
        work.importedLocal = true;
        saveTasks();
    } catch { /* dati locali illeggibili: si parte vuoti */ }
}

function saveTasks() {
    revision++;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 300);
}

function flushSave() {
    const currentRevision = revision;
    const snapshot = structuredClone({ version: 2, tasks, work });
    saving = saving.then(async () => {
        try {
            await Auth.saveVault(snapshot);
            savedRevision = currentRevision;
            setSyncError(false);
            return true;
        } catch (error) {
            document.getElementById('sync-error').textContent = `Salvataggio non riuscito: ${error.message}`;
            setSyncError(true);
            return false;
        }
    });
    return saving;
}

function setSyncError(failed) {
    document.getElementById('sync-error').hidden = !failed;
}

function formatDateTime(dateString) {
    return new Date(dateString).toLocaleString('it-IT', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
}

function quadrantFor(when, who) {
    const urgent = when === 'now' || when === 'today';
    const mine = who === 'me';
    return urgent ? (mine ? 'do' : 'delegate') : (mine ? 'schedule' : 'delete');
}

function getMeta(task, quadrant) {
    return {
        when: task.when || (quadrant === 'do' || quadrant === 'delegate' ? 'today' : 'week'),
        who: task.who || (quadrant === 'do' || quadrant === 'schedule' ? 'me' : 'other')
    };
}

function renderTasks() {
    let resultCount = 0;
    quadrants.forEach(quadrant => {
        const area = document.getElementById(`area-${quadrant}`);
        area.innerHTML = '';
        const visibleTasks = tasks[quadrant].filter(taskMatchesSearch);
        resultCount += visibleTasks.length;
        const activeTasks = visibleTasks.filter(task => !task.completed);
        const completedTasks = visibleTasks.filter(task => task.completed);
        activeTasks.forEach(task => area.appendChild(createTaskElement(task, quadrant)));
        if (completedTasks.length > 0) {
            const section = document.createElement('div');
            section.className = 'completed-section';
            const label = document.createElement('div');
            label.className = 'completed-label';
            label.textContent = `Completati (${completedTasks.length})`;
            section.appendChild(label);
            completedTasks.forEach(task => section.appendChild(createTaskElement(task, quadrant)));
            area.appendChild(section);
        }
    });
    const status = document.getElementById('search-status');
    status.hidden = !searchQuery;
    const workCount = typeof workMatchesCount === 'function' ? workMatchesCount() : { tasks: 0, calls: 0 };
    const total = resultCount + workCount.tasks + workCount.calls;
    status.textContent = !searchQuery ? ''
        : total === 0 ? `Nessun risultato per “${searchQuery}”.`
        : `Risultati per “${searchQuery}”: ${resultCount} promemoria, ${workCount.tasks} attività, ${workCount.calls} appunti call.`;
}

function createTaskElement(task, quadrant) {
    const item = document.createElement('div');
    item.className = `task-item ${task.completed ? 'completed' : ''}`;
    item.draggable = !task.completed;
    item.dataset.taskId = task.id;
    item.dataset.quadrant = quadrant;
    const meta = getMeta(task, quadrant);
    const expanded = expandedTaskId === task.id && !task.completed;
    const info = expanded
        ? `<div class="task-options">
            ${Object.entries(WHEN_LABELS).map(([k, l]) => `<button type="button" class="opt${meta.when === k ? ' selected' : ''}" data-when="${k}">${l}</button>`).join('')}
            <span class="opt-sep"></span>
            ${Object.entries(WHO_LABELS).map(([k, l]) => `<button type="button" class="opt${meta.who === k ? ' selected' : ''}" data-who="${k}">${l}</button>`).join('')}
        </div>`
        : `<span class="task-timestamp">${WHEN_LABELS[meta.when]} · ${WHO_LABELS[meta.who]}</span>`;
    item.innerHTML = `
        <div class="task-complete" onclick="toggleComplete('${task.id}', '${quadrant}')"></div>
        <div class="task-text">${escapeHtml(task.text)}</div>
        ${info}
        <div class="task-delete" onclick="deleteTask('${task.id}', '${quadrant}')">×</div>`;
    item.addEventListener('click', event => {
        const opt = event.target.closest('.opt');
        if (opt) {
            updateTaskMeta(task.id, quadrant, opt.dataset.when ? { when: opt.dataset.when } : { who: opt.dataset.who });
        } else if (!event.target.closest('.task-complete, .task-delete') && !task.completed) {
            expandedTaskId = expandedTaskId === task.id ? null : task.id;
            renderTasks();
        }
    });
    item.addEventListener('dragstart', handleDragStart);
    item.addEventListener('dragend', handleDragEnd);
    return item;
}

function handleDragStart(event) {
    const item = event.target.closest('.task-item');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', JSON.stringify({ taskId: item.dataset.taskId, quadrant: item.dataset.quadrant }));
    item.classList.add('dragging');
}

function handleDragEnd(event) {
    event.target.closest('.task-item').classList.remove('dragging');
    document.querySelectorAll('.tasks-area').forEach(area => area.classList.remove('drag-over'));
}

function setupEventListeners() {
    document.querySelectorAll('.tasks-area').forEach(area => {
        area.addEventListener('dragover', event => {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            area.classList.add('drag-over');
        });
        area.addEventListener('dragleave', () => area.classList.remove('drag-over'));
        area.addEventListener('drop', handleDrop);
    });
    document.querySelectorAll('.new-task-input').forEach(input => {
        input.addEventListener('keypress', event => {
            if (event.key !== 'Enter') return;
            addTask(event.target.value, event.target.dataset.quadrant);
            event.target.value = '';
        });
    });
}

function setupModal() {
    const modal = document.getElementById('modal');
    const form = document.getElementById('task-form');
    const input = document.getElementById('task-text');
    const close = () => { modal.hidden = true; form.reset(); };
    document.getElementById('open-modal').addEventListener('click', () => { modal.hidden = false; input.focus(); });
    document.getElementById('cancel-modal').addEventListener('click', close);
    modal.addEventListener('click', event => { if (event.target === modal) close(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !modal.hidden) close(); });
    form.addEventListener('submit', event => {
        event.preventDefault();
        const when = form.elements.when.value;
        const who = form.elements.who.value;
        addTask(input.value, quadrantFor(when, who), when, who);
        close();
    });
}

function handleDrop(event) {
    event.preventDefault();
    event.stopPropagation();
    const data = JSON.parse(event.dataTransfer.getData('text/plain'));
    const target = event.currentTarget;
    moveTask(data.taskId, data.quadrant, target.closest('.quadrant').dataset.quadrant);
    target.classList.remove('drag-over');
}

function addTask(text, quadrant, when, who) {
    const trimmed = text.trim();
    if (!trimmed) return;
    tasks[quadrant].push({ id: Date.now().toString(), text: trimmed, completed: false, when, who, createdAt: new Date().toISOString() });
    saveTasks();
    renderTasks();
}

function updateTaskMeta(taskId, quadrant, changes) {
    const task = tasks[quadrant].find(item => item.id === taskId);
    if (!task) return;
    Object.assign(task, getMeta(task, quadrant), changes);
    moveTask(taskId, quadrant, quadrantFor(task.when, task.who));
}

function moveTask(taskId, fromQuadrant, toQuadrant) {
    const taskIndex = tasks[fromQuadrant].findIndex(task => task.id === taskId);
    if (taskIndex === -1) return;
    const [task] = tasks[fromQuadrant].splice(taskIndex, 1);
    tasks[toQuadrant].push(task);
    saveTasks();
    renderTasks();
}

function deleteTask(taskId, quadrant) {
    tasks[quadrant] = tasks[quadrant].filter(task => task.id !== taskId);
    saveTasks();
    renderTasks();
}

function toggleComplete(taskId, quadrant) {
    const task = tasks[quadrant].find(item => item.id === taskId);
    if (!task) return;
    task.completed = !task.completed;
    saveTasks();
    renderTasks();
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}
