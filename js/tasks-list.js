/* ========================================
   ЗАДАЧИ: СПИСОК, ДИАЛОГ, БОКОВАЯ ПАНЕЛЬ
======================================== */

const TASK_ICONS = {
    edit: {
        light: '<img src="../img/edit-light.svg" alt="">',
        dark: '<img src="../img/edit-dark.svg" alt="">'
    },

    delete: {
        light: '<img src="../img/delete-light.svg" alt="">',
        dark: '<img src="../img/delete-dark.svg" alt="">'
    }
};

function findTask(element) {
    const row = element.closest("tr");

    if (!row) return null;

    const index = Number(row.dataset.index);

    if (Number.isInteger(index) && index >= 0 && index < tasks.length) {
        return tasks[index];
    }

    return tasks.find(task =>
        String(task.id) === row.dataset.id
    ) || null;
}

function formatTaskDate(value, fullYear) {

    // Приводим значение к строке
    const dateValue = String(value || "").trim();

    if (!dateValue) return "";

    let day, month, year;

    // Старый формат: YYYY-MM-DD
    let match = dateValue.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (match) {
        year = match[1];
        month = match[2];
        day = match[3];

    } else {
        // Новый формат: DD.MM.YY
        match = dateValue.match(/^(\d{2})\.(\d{2})\.(\d{2})$/);

        if (!match) return "";

        day = match[1];
        month = match[2];
        year = String(2000 + Number(match[3]));
    }

    // Проверяем корректность даты
    const date = new Date(
        Number(year),
        Number(month) - 1,
        Number(day)
    );

    if (
        date.getFullYear() !== Number(year) ||
        date.getMonth() !== Number(month) - 1 ||
        date.getDate() !== Number(day)
    ) {
        return "";
    }

    return fullYear
        ? `${day}.${month}.${year}`
        : `${day}.${month}.${year.slice(-2)}`;
}

// function isTaskImage(file) {
//     return file && typeof file.dataUrl === "string" && file.dataUrl.startsWith("data:image/");
// }

// Преобразование даты для отображения
function formatTaskDate(value, fullYear) {

    const dateValue = String(value || "").trim();

    if (!dateValue) return "";

    let day, month, year;
    let match = dateValue.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    // Старый формат YYYY-MM-DD
    if (match) {
        year = match[1];
        month = match[2];
        day = match[3];

    } else {
        // Новый формат DD.MM.YY
        match = dateValue.match(/^(\d{2})\.(\d{2})\.(\d{2})$/);

        if (!match) return "";

        day = match[1];
        month = match[2];
        year = String(2000 + Number(match[3]));
    }

    // Проверяем существование даты
    const date = new Date(
        Number(year),
        Number(month) - 1,
        Number(day)
    );

    if (
        date.getFullYear() !== Number(year) ||
        date.getMonth() !== Number(month) - 1 ||
        date.getDate() !== Number(day)
    ) {
        return "";
    }

    return fullYear
        ? `${day}.${month}.${year}`
        : `${day}.${month}.${year.slice(-2)}`;
}


function deadlineLabel(task) {
    const from = formatTaskDate(task.dateFrom, false);
    const to = formatTaskDate(task.dateTo, false);

    if (from && to) {
        return `${from} —\n${to}`;
    }

    return from || to || "Нет";
}

// Полный дедлайн для боковой панели
function deadlineFull(task) {
    const from = formatTaskDate(task.dateFrom, true);
    const to = formatTaskDate(task.dateTo, true);

    if (from && to) return `${from} — ${to}`;

    return from || to || "Нет";
}

// Проверяем, является ли вложение изображением
function isTaskImage(file) {
    return file &&
        typeof file.dataUrl === "string" &&
        file.dataUrl.startsWith("data:image/");
}

function renderTasks() {

    closeTaskPanel();

    if (tasks.length === 0) {

        tasksContainer.innerHTML = `
            <div class="notes-empty">
                <h1>У вас пока нет задач</h1>
                <button class="create-note-btn" id="create-task" type="button">Создать новую задачу</button>
            </div>`;

    } else {

        const rows = tasks.map((task, index) => `
            <tr data-id="${task.id}" data-index="${index}">
                <td>
                    <div class="task-name-cell">
                        <input class="task-check" type="checkbox" aria-label="Отметить задачу" ${task.done ? "checked" : ""}>
                        <button type="button" class="task-name">${escapeHTML(task.title)}</button>
                    </div>
                </td>
                <td class="task-deadline">${escapeHTML(deadlineLabel(task))}</td>
            </tr>`).join("");

        tasksContainer.innerHTML = `
            <div class="tasks-list">
                <h1>Мои задачи</h1>
                <table class="tasks-table">
                    <thead>
                        <tr>
                            <th>Название</th>
                            <th>Дедлайн</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
                <button class="create-task-btn" id="create-task" type="button">Создать новую задачу</button>
            </div>`;
    }

    document.getElementById("create-task").addEventListener("click", () => showTaskForm());
}

tasksContainer.addEventListener("dblclick", event => {
    const name = event.target.closest(".task-name");
    if (name) openTaskPanel(findTask(name));
});

tasksContainer.addEventListener("keydown", event => {
    const name = event.target.closest(".task-name");
    if (name && event.key === "Enter") openTaskPanel(findTask(name));
});

tasksContainer.addEventListener("change", event => {
    const checkbox = event.target.closest(".task-check");
    if (!checkbox) return;

    const task = findTask(checkbox);
    if (!task) return;

    task.done = checkbox.checked;
    saveTasks();
});


function finishTask(draft, task) {

    if (task) {
        task.title = draft.title;
        task.dateFrom = draft.dateFrom;
        task.dateTo = draft.dateTo;
        task.description = draft.description;
        task.files = draft.files;
        saveTasks();
        renderTasks();
        return;
    }

    ask("Хотите сохранить задачу?", () => {
        tasks.push({
            id: Date.now(),
            title: draft.title,
            dateFrom: draft.dateFrom,
            dateTo: draft.dateTo,
            description: draft.description,
            files: draft.files,
            done: false
        });
        saveTasks();
        renderTasks();
    }, renderTasks);
}


function getTaskIcon(iconName) {
    const theme = document.documentElement.dataset.theme || "light";
    return TASK_ICONS[iconName][theme];
}

function updateTaskPanelIcons() {
    const panel = document.getElementById("task-panel");
    if (!panel) return;

    panel.querySelectorAll(".task-panel-actions button[data-icon]").forEach(button => {
        button.innerHTML = getTaskIcon(button.dataset.icon);
    });
}

const taskThemeObserver = new MutationObserver(() => {
    updateTaskPanelIcons();
});

taskThemeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"]
});


function deleteTask(task) {
    ask(`Удалить задачу «${escapeHTML(task.title)}»?`, () => {
        tasks = tasks.filter(item => item !== task);
        saveTasks();
        renderTasks();
    });
}

function closeTaskPanel() {
    ["task-panel", "task-overlay"].forEach(id => {
        const element = document.getElementById(id);
        if (element) element.remove();
    });
}

function openTaskPanel(task) {
    if (!task) return;

    closeTaskPanel();
    if (typeof closePanel === "function") closePanel();

    const overlay = document.createElement("div");
    overlay.className = "task-overlay";
    overlay.id = "task-overlay";
    overlay.addEventListener("click", closeTaskPanel);

    const files = Array.isArray(task.files) ? task.files : [];
    const filesHtml = files.length
        ? files.map(file => isTaskImage(file)
            ? `<img class="task-file-thumb" src="${file.dataUrl}" alt="${escapeHTML(file.name || "Файл")}">`
            : `<span class="task-file-chip">${escapeHTML(file.name || "Файл")}</span>`
        ).join("")
        : `<span class="task-file-empty">Нет</span>`;

    const panel = document.createElement("aside");
    panel.className = "task-panel";
    panel.id = "task-panel";
    panel.setAttribute("aria-label", "Информация о задаче");

    panel.innerHTML = `
        <button type="button" class="task-panel-close" aria-label="Закрыть">×</button>

        <div class="task-panel-row"><b>Название</b><span class="task-chip">${escapeHTML(task.title)}</span></div>
        <div class="task-panel-row"><b>Дедлайн</b><span class="task-chip">${escapeHTML(deadlineFull(task))}</span></div>

        <label for="task-panel-description"><b>Описание задачи</b></label>
        <textarea id="task-panel-description" maxlength="500"></textarea>

        <div class="task-files-head"><b>Прикрепленные файлы</b></div>
        <div class="task-files-row">
            <div class="task-files">${filesHtml}</div>
            <div class="task-panel-actions">
                <button type="button" data-action="edit" data-icon="edit" aria-label="Редактировать">
                    ${getTaskIcon("edit")}
                </button>
                <button type="button" data-action="delete" data-icon="delete" aria-label="Удалить">
                    ${getTaskIcon("delete")}
                </button>
            </div>
        </div>
    `;

    const textarea = panel.querySelector("textarea");
    textarea.value = task.description || "";

    textarea.addEventListener("input", () => {
        task.description = textarea.value;
        saveTasks();
    });

    panel.querySelector(".task-panel-close").addEventListener("click", closeTaskPanel);

    panel.addEventListener("click", event => {
        const action = event.target.closest("[data-action]");
        if (!action) return;

        if (action.dataset.action === "edit") {
            closeTaskPanel();
            showTaskForm(task);
        }

        if (action.dataset.action === "delete") {
            deleteTask(task);
        }
    });

    document.body.append(overlay, panel);
    panel.querySelector(".task-panel-close").focus();
}

document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeTaskPanel();
});

document.querySelectorAll(".sidebar-link").forEach(button => {
    button.addEventListener("click", () => {
        if (button.dataset.tab !== "my-tasks") closeTaskPanel();
    });
});

renderTasks();
