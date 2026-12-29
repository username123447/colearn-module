/* ========================================
   ЗАДАЧИ: ДАННЫЕ И ФОРМА
======================================== */

const tasksContainer = document.getElementById("tasks-container");

const TASK_FILE_LIMIT = 5;
const TASK_FILE_MAX_BYTES = 700000;


function loadTasks() {
    try {
        const savedTasks = JSON.parse(localStorage.getItem("tasks"));
        return Array.isArray(savedTasks) ? savedTasks : [];
    } catch (error) {
        return [];
    }
}

let tasks = loadTasks();

function saveTasks() {
    try {
        localStorage.setItem("tasks", JSON.stringify(tasks));
    } catch (error) {
        try {
            const withoutFiles = tasks.map(task => ({ ...task, files: [] }));
            localStorage.setItem("tasks", JSON.stringify(withoutFiles));
        } catch (secondError) {}
    }
}

function readTaskFiles(fileList) {
    const files = [...fileList].slice(0, TASK_FILE_LIMIT);

    return Promise.all(files.map(file => new Promise(resolve => {
        if (file.size > TASK_FILE_MAX_BYTES) {
            resolve({ error: file.name });
            return;
        }

        const reader = new FileReader();
        reader.onload = () => resolve({
            name: file.name,
            type: file.type,
            dataUrl: reader.result
        });
        reader.onerror = () => resolve({ error: file.name });
        reader.readAsDataURL(file);
    })));
}

// Приводим дату к формату системного input[type="date"]
function toNativeDate(value) {
    if (!value) return "";

    const text = String(value).trim();

    // Уже правильный формат YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        return text;
    }

    // Старый формат DD.MM.YY или DD.MM.YYYY
    const match = text.match(
        /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/
    );

    if (!match) return "";

    const day = match[1];
    const month = match[2];

    const year = match[3].length === 2
        ? "20" + match[3]
        : match[3];

    const date = new Date(
        Number(year),
        Number(month) - 1,
        Number(day)
    );

    // Проверяем существование даты
    if (
        date.getFullYear() !== Number(year) ||
        date.getMonth() !== Number(month) - 1 ||
        date.getDate() !== Number(day)
    ) {
        return "";
    }

    return `${year}-${month}-${day}`;
}


function showTaskForm(task) {

    const draftFiles = task && Array.isArray(task.files)
        ? task.files.map(file => ({ ...file }))
        : [];

    tasksContainer.innerHTML = `
        <form class="task-form" id="task-form">

            <label class="task-label" for="task-title">Название задачи</label>
            <input type="text" id="task-title" maxlength="120" autocomplete="off" required>

            <div class="task-deadline-block">
                <span class="task-label">Дедлайн задачи</span>
                <div class="task-deadline-row">
                    <label class="task-date">С
                        <input
                            type="date"
                            class="task-deadline-input"
                        >
                    </label>

                    <label class="task-date">До
                        <input
                            type="date"
                            class="task-deadline-input"
                        >
                    </label>
                </div>
            </div>

            <label class="task-label" for="task-description">Описание задачи</label>
            <textarea id="task-description" maxlength="500"></textarea>

            <div class="task-attach-row">
                <span class="task-label">Прикрепить файлы</span>
                <button type="button" class="task-attach-btn" id="task-attach-btn" aria-label="Прикрепить файлы"></button>
                <input type="file" id="task-files" multiple hidden>
            </div>

            <div class="task-draft-files" id="task-draft-files"></div>
            <p class="task-file-note" id="task-file-note"></p>

            <button type="submit" class="task-done-btn">Готово</button>

        </form>
    `;

    const form = document.getElementById("task-form");
    const titleInput = document.getElementById("task-title");
    const dateInputs = form.querySelectorAll(".task-deadline-input");
    const dateFromInput = dateInputs[0];
    const dateToInput = dateInputs[1];
    const descriptionInput = document.getElementById("task-description");
    const fileInput = document.getElementById("task-files");
    const note = document.getElementById("task-file-note");

    if (task) {
        titleInput.value = task.title || "";

        dateFromInput.value = toNativeDate(task.dateFrom);
        dateToInput.value = toNativeDate(task.dateTo);

        descriptionInput.value = task.description || "";
    }

    function isImageFile(file) {
        return file && typeof file.dataUrl === "string" && file.dataUrl.startsWith("data:image/");
    }

    function renderDraftFiles() {
        const box = document.getElementById("task-draft-files");

        box.innerHTML = draftFiles.map((file, index) => `
            <span class="task-draft-file">
                ${isImageFile(file) ? `<img src="${file.dataUrl}" alt="">` : ""}
                <span>${escapeHTML(file.name || "Файл")}</span>
                <button type="button" data-remove-file="${index}" aria-label="Убрать файл">×</button>
            </span>
        `).join("");
    }

    renderDraftFiles();

    document.getElementById("task-attach-btn").addEventListener("click", () => {
        fileInput.click();
    });

    fileInput.addEventListener("change", async () => {
        const room = TASK_FILE_LIMIT - draftFiles.length;
        const selected = [...fileInput.files].slice(0, Math.max(room, 0));
        fileInput.value = "";

        if (selected.length === 0) {
            note.textContent = draftFiles.length >= TASK_FILE_LIMIT
                ? "Можно прикрепить не больше 5 файлов"
                : "";
            return;
        }

        const loaded = await readTaskFiles(selected);
        const rejected = loaded.filter(item => item.error).map(item => item.error);
        loaded.filter(item => item.dataUrl).forEach(item => draftFiles.push(item));
        renderDraftFiles();

        note.textContent = rejected.length
            ? "Не прикреплены (файл больше 700 КБ): " + rejected.join(", ")
            : "";
    });

    form.addEventListener("click", event => {
        const removeButton = event.target.closest("[data-remove-file]");
        if (!removeButton) return;
        draftFiles.splice(Number(removeButton.dataset.removeFile), 1);
        renderDraftFiles();
    });

    form.addEventListener("submit", event => {
        event.preventDefault();

        const title = titleInput.value.trim();

        if (!title) {
            titleInput.focus();
            return;
        }

        finishTask({
            title: title,
            dateFrom: dateFromInput.value,
            dateTo: dateToInput.value,
            description: descriptionInput.value.trim(),
            files: draftFiles.map(file => ({ ...file }))
        }, task);
    });

    titleInput.focus();
}