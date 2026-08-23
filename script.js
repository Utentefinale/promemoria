const STORAGE_KEY = 'eisenhower-tasks';
const quadrants = ['do', 'schedule', 'delegate', 'delete'];
let tasks = { do: [], schedule: [], delegate: [], delete: [] };

loadTasks();
renderTasks();
setupEventListeners();

function loadTasks() {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) tasks = JSON.parse(saved);
}

function saveTasks() { localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks)); }

function formatDateTime(dateString) {
    return new Date(dateString).toLocaleString('it-IT', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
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
    item.innerHTML = `
        <div class="task-complete" onclick="toggleComplete('${task.id}', '${quadrant}')"></div>
        <div class="task-text">${escapeHtml(task.text)}</div>
        <span class="task-timestamp">${formatDateTime(task.createdAt)}</span>
        <div class="task-delete" onclick="deleteTask('${task.id}', '${quadrant}')">×</div>`;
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

function handleDrop(event) {
    event.preventDefault();
    event.stopPropagation();
    const data = JSON.parse(event.dataTransfer.getData('text/plain'));
    const target = event.currentTarget;
    moveTask(data.taskId, data.quadrant, target.closest('.quadrant').dataset.quadrant);
    target.classList.remove('drag-over');
}

function addTask(text, quadrant) {
    const trimmed = text.trim();
    if (!trimmed) return;
    tasks[quadrant].push({ id: Date.now().toString(), text: trimmed, completed: false, createdAt: new Date().toISOString() });
    saveTasks();
    renderTasks();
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
