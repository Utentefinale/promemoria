const STORAGE_KEY = 'eisenhower-tasks';
const quadrants = ['do', 'schedule', 'delegate', 'delete'];
const WHEN_LABELS = { now: 'Ora', today: 'Oggi', tomorrow: 'Domani', weekend: 'Fine settimana', week: 'Prossima settimana' };
const WHO_LABELS = { me: 'Tu', other: 'Qualcun altro' };
let expandedTaskId = null;
let tasks = { do: [], schedule: [], delegate: [], delete: [] };

let saveTimer = null;
let saving = Promise.resolve();

setupEventListeners();
setupModal();
setupAuth();

function setupAuth() {
    const overlay = document.getElementById('auth');
    const form = document.getElementById('auth-form');
    const username = document.getElementById('auth-username');
    const status = document.getElementById('auth-status');
    const buttons = form.querySelectorAll('button');
    const setBusy = busy => buttons.forEach(button => { button.disabled = busy; });
    const fail = error => { status.textContent = error.message; setBusy(false); };

    async function enter() {
        status.textContent = 'Caricamento promemoria...';
        await loadTasks();
        renderTasks();
        overlay.hidden = true;
        document.body.classList.add('authenticated');
        status.textContent = '';
        setBusy(false);
    }

    document.getElementById('auth-login').addEventListener('click', async () => {
        setBusy(true);
        status.textContent = 'Conferma con la tua passkey...';
        try {
            await Auth.login();
            await enter();
        } catch (error) { fail(error); }
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        setBusy(true);
        status.textContent = 'Creazione passkey...';
        try {
            await Auth.register(username.value.trim());
            await enter();
        } catch (error) { fail(error); }
    });

    document.getElementById('logout').addEventListener('click', async () => {
        clearTimeout(saveTimer);
        await flushSave();
        await Auth.logout();
        location.reload();
    });
}

async function loadTasks() {
    const vault = await Auth.loadVault();
    if (vault) {
        tasks = vault;
        return;
    }
    // Prima sessione: importa i promemoria salvati localmente dalla versione precedente
    const legacy = localStorage.getItem(STORAGE_KEY);
    if (legacy) {
        tasks = JSON.parse(legacy);
        await Auth.saveVault(tasks);
        localStorage.removeItem(STORAGE_KEY);
    }
}

function saveTasks() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 300);
}

function flushSave() {
    saving = saving.then(() => Auth.saveVault(tasks)).then(
        () => setSyncError(false),
        () => setSyncError(true)
    );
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
    quadrants.forEach(quadrant => {
        const area = document.getElementById(`area-${quadrant}`);
        area.innerHTML = '';
        const activeTasks = tasks[quadrant].filter(task => !task.completed);
        const completedTasks = tasks[quadrant].filter(task => task.completed);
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
