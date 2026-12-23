/* ========================================
   ЗАМЕТКИ: СПИСОК, ДИАЛОГИ, БОКОВАЯ ПАНЕЛЬ
   Подключать ПОСЛЕ notes.js
======================================== */

const NOTE_ICONS = {
    download: {
        light: '<img src="../img/download-light.svg" alt="">',
        dark: '<img src="../img/download-dark.svg" alt="">'
    },

    edit: {
        light: '<img src="../img/edit-light.svg" alt="">',
        dark: '<img src="../img/edit-dark.svg" alt="">'
    },

    delete: {
        light: '<img src="../img/delete-light.svg" alt="">',
        dark: '<img src="../img/delete-dark.svg" alt="">'
    }
};

const findNote = element => notes.find(n => String(n.id) === element.closest("tr").dataset.id);

// Убираем из сохранённого HTML скрипты и обработчики событий
function safeHTML(html) {
    const doc = new DOMParser().parseFromString(html || "", "text/html");
    doc.querySelectorAll("script,iframe,object,embed,style,link").forEach(el => el.remove());
    doc.querySelectorAll("*").forEach(el => [...el.attributes].forEach(attr => {
        if (/^on/i.test(attr.name) || /^\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
    }));
    return doc.body.innerHTML;
}


// ========================================
// СПИСОК
// ========================================

function renderNotes() {

    closePanel();

    if (notes.length === 0) {

        notesContainer.innerHTML = `
            <div class="notes-empty">
                <h1>У вас пока нет заметок</h1>
                <button class="create-note-btn" id="create-note">Создать новую заметку</button>
            </div>`;

    } else {

        const rows = notes.map(note => `
            <tr data-id="${note.id}">
                <td><button type="button" class="note-name">${escapeHTML(note.title)}</button></td>
                <td>${escapeHTML(note.date)}</td>
                <td>
                    <span class="note-annotation">${escapeHTML(note.annotation || "")}</span>
                    <button type="button" class="note-more" aria-label="Действия" aria-haspopup="menu">⋮</button>
                </td>
            </tr>`).join("");

        notesContainer.innerHTML = `
            <div class="notes-list">
                <h1>Мои заметки</h1>
                <table class="notes-table">
                    <thead><tr><th>Название</th><th>Дата</th><th>Аннотация</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
                <button class="create-note-btn" id="create-note">Создать новую заметку</button>
            </div>`;
    }

    document.getElementById("create-note").addEventListener("click", () => showNoteForm());
}

// Двойной клик по названию (или Enter с клавиатуры) открывает боковую панель
notesContainer.addEventListener("dblclick", event => {
    if (event.target.closest(".note-name")) openPanel(findNote(event.target));
});

notesContainer.addEventListener("click", event => {

    const name = event.target.closest(".note-name");
    if (name && event.detail === 0) openPanel(findNote(name));

    const more = event.target.closest(".note-more");
    if (more) openMenu(more, findNote(more));
});


// ========================================
// ДИАЛОГИ
// ========================================

function openDialog(html) {
    const dialog = document.createElement("dialog");
    dialog.className = "note-dialog";
    dialog.innerHTML = html;
    document.body.append(dialog);
    dialog.addEventListener("close", () => dialog.remove());
    dialog.showModal();
    return dialog;
}

// «Да / Нет». Закрытие через Esc ничего не делает
function ask(question, onYes, onNo) {

    const dialog = openDialog(`
        <h2>${question}</h2>
        <div class="dialog-buttons">
            <button type="button" data-answer="yes">Да</button>
            <button type="button" data-answer="no">Нет</button>
        </div>`);

    dialog.addEventListener("click", event => {
        const answer = event.target.dataset.answer;
        if (!answer) return;
        dialog.close();
        if (answer === "yes" && onYes) onYes();
        if (answer === "no" && onNo) onNo();
    });
}

function askTitle(onSave) {

    const dialog = openDialog(`
        <form>
            <h2>Введите название</h2>
            <input type="text" placeholder="Название вашей заметки" maxlength="80" required>
            <button type="submit">Сохранить</button>
        </form>`);

    dialog.querySelector("form").addEventListener("submit", event => {
        event.preventDefault();
        const title = dialog.querySelector("input").value.trim();
        if (!title) return;
        dialog.close();
        onSave(title);
    });
}

// Вызывается из notes.js по кнопке «Готово»
function finishNote(editor, note) {

    const content = editor.innerHTML.replace(/\u200B/g, "");
    const text = editor.innerText.replace(/\u200B/g, "").trim();

    // Редактирование существующей заметки: сохраняем сразу
    if (note) {
        note.content = content;
        note.text = text;
        saveNotes();
        renderNotes();
        return;
    }

    // Новая заметка: «Хотите сохранить?» → «Введите название» → таблица
    ask("Хотите сохранить заметку?", () => askTitle(title => {
        notes.push({
            id: Date.now(),
            title: title,
            text: text,
            content: content,
            annotation: "",
            date: new Date().toLocaleDateString("ru-RU")
        });
        saveNotes();
        renderNotes();
    }), renderNotes);
}


// ========================================
// ДЕЙСТВИЯ: СКАЧАТЬ / РЕДАКТИРОВАТЬ / УДАЛИТЬ
// ========================================
function getNoteIcon(iconName) {
    const theme = document.documentElement.dataset.theme || "light";

    return NOTE_ICONS[iconName][theme];
}

// Обновляем иконки при изменении темы
function updatePanelIcons() {

    const panel = document.getElementById("note-panel");

    // Если панель закрыта, ничего не делаем
    if (!panel) return;

    // Находим все кнопки с иконками
    const buttons = panel.querySelectorAll(
        ".panel-actions button[data-icon]"
    );

    buttons.forEach(button => {

        const iconName = button.dataset.icon;

        // Подставляем картинку для текущей темы
        button.innerHTML = getNoteIcon(iconName);

    });
}


// Следим за изменением темы сайта
const themeObserver = new MutationObserver(() => {
    updatePanelIcons();
});

// Отслеживаем изменение data-theme у HTML
themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"]
});

function runAction(action, note) {

    if (action === "download") downloadNote(note);

    if (action === "edit") {
        closePanel();
        showNoteForm(note);
    }

    if (action === "delete") {
        ask(`Удалить заметку «${escapeHTML(note.title)}»?`, () => {
            notes = notes.filter(item => item !== note);
            saveNotes();
            renderNotes();
        });
    }
}

function downloadNote(note) {

    const body = `${note.title}\n${note.date}\n\n`
        + (note.annotation ? note.annotation + "\n\n" : "")
        + note.text;

    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([body], { type: "text/plain;charset=utf-8" }));
    link.download = note.title.replace(/[\\/:*?"<>|]/g, "_") + ".txt";
    link.click();

    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}


// ========================================
// МЕНЮ «⋮»
// ========================================

function closeMenu() {
    document.querySelectorAll(".note-menu").forEach(menu => menu.remove());
}

function openMenu(button, note) {

    closeMenu();

    const menu = document.createElement("div");
    menu.className = "note-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
        <button type="button" role="menuitem" data-action="download">Скачать</button>
        <button type="button" role="menuitem" data-action="edit">Редактировать</button>
        <button type="button" role="menuitem" data-action="delete">Удалить</button>`;

    const rect = button.getBoundingClientRect();
    menu.style.top = rect.bottom + window.scrollY + "px";
    menu.style.right = document.documentElement.clientWidth - rect.right + "px";

    menu.addEventListener("click", event => {
        const action = event.target.dataset.action;
        if (action) runAction(action, note);
    });

    document.body.append(menu);
    setTimeout(() => document.addEventListener("click", closeMenu, { once: true }));
}


// ========================================
// БОКОВАЯ ПАНЕЛЬ
// ========================================

function closePanel() {
    ["note-panel", "note-overlay"].forEach(id => {
        const element = document.getElementById(id);
        if (element) element.remove();
    });
}

function openPanel(note) {

    closePanel();

    const overlay = document.createElement("div");
    overlay.className = "note-overlay";
    overlay.id = "note-overlay";
    overlay.addEventListener("click", closePanel);

    const panel = document.createElement("aside");
    panel.className = "note-panel";
    panel.id = "note-panel";
    panel.setAttribute("aria-label", "Информация о заметке");

    panel.innerHTML = `
        <button type="button" class="panel-close" aria-label="Закрыть">×</button>

        <div class="panel-row"><b>Название</b><span class="chip">${escapeHTML(note.title)}</span></div>
        <div class="panel-row"><b>Дата создания</b><span class="chip">${escapeHTML(note.date)}</span></div>

        <label for="panel-annotation"><b>Аннотация</b></label>
        <textarea id="panel-annotation" placeholder=""></textarea>

        <div class="panel-actions">

            <button type="button"
                data-action="download"
                data-icon="download"
                aria-label="Скачать">
                ${getNoteIcon("download")}
            </button>

            <button type="button"
                data-action="edit"
                data-icon="edit"
                aria-label="Редактировать">
                ${getNoteIcon("edit")}
            </button>

            <button type="button"
                data-action="delete"
                data-icon="delete"
                aria-label="Удалить">
                ${getNoteIcon("delete")}
            </button>

        </div>
     `;
    const textarea = panel.querySelector("textarea");
    textarea.value = note.annotation || "";

    // Аннотация сохраняется сразу и обновляется в таблице
    textarea.addEventListener("input", () => {
        note.annotation = textarea.value;
        saveNotes();
        const cell = document.querySelector(`tr[data-id="${note.id}"] .note-annotation`);
        if (cell) cell.textContent = textarea.value;
    });

    panel.querySelector(".panel-close").addEventListener("click", closePanel);

    panel.addEventListener("click", event => {
        const action = event.target.closest("[data-action]");
        if (action) runAction(action.dataset.action, note);
    });

    document.body.append(overlay, panel);
    panel.querySelector(".panel-close").focus();
}

document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
        closeMenu();
        closePanel();
    }
});


// Показываем первое состояние при загрузке
renderNotes();
