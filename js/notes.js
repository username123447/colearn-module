/* ========================================
   ЗАМЕТКИ
======================================== */

const notesContainer = document.getElementById("notes-container");


// Загружаем заметки из localStorage
function loadNotes() {
    try {
        const savedNotes = JSON.parse(localStorage.getItem("notes"));

        return Array.isArray(savedNotes) ? savedNotes : [];

    } catch (error) {
        return [];
    }
}

let notes = loadNotes();


// ========================================
// СОХРАНЕНИЕ
// ========================================

function saveNotes() {
    localStorage.setItem("notes", JSON.stringify(notes));
}


// ========================================
// ЗАЩИТА ТЕКСТА
// ========================================

function escapeHTML(text) {
    return String(text).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[char]);
}


// ========================================
// ОТОБРАЖЕНИЕ ЗАМЕТОК
// ========================================

function renderNotes() {

    // Вариант 1: заметок нет
    if (notes.length === 0) {

        notesContainer.innerHTML = `
            <div class="notes-empty">

                <h1>У вас пока нет заметок</h1>

                <button class="create-note-btn" id="create-note">
                    Создать новую заметку
                </button>

            </div>
        `;

    }

    // Вариант 2: заметки существуют
    else {

        const tableRows = notes.map(note => `
            <tr data-id="${note.id}">
                <td>${escapeHTML(note.title)}</td>
                <td>${escapeHTML(note.date)}</td>
            </tr>
        `).join("");

        notesContainer.innerHTML = `
            <div class="notes-header">

                <h1>Мои заметки</h1>

                <button class="create-note-btn" id="create-note">
                    + Создать новую
                </button>

            </div>

            <table class="notes-table">

                <thead>
                    <tr>
                        <th>Название</th>
                        <th>Дата создания</th>
                    </tr>
                </thead>

                <tbody>
                    ${tableRows}
                </tbody>

            </table>
        `;
    }

    // Кнопка создания
    document.getElementById("create-note")
        .addEventListener("click", showNoteForm);
}


// ========================================
// ФОРМА СОЗДАНИЯ
// ========================================

function showNoteForm() {

    notesContainer.innerHTML = `
        <form class="note-form" id="note-form">

            <!-- Панель форматирования -->
            <div class="note-toolbar">

                <div class="note-formatting">

                    <button type="button" data-command="bold">
                        <b>B</b>
                    </button>

                    <span class="italic-placeholder">/</span>

                    <button type="button" data-command="italic">
                        <i>I</i>
                    </button>

                    <button type="button" data-command="underline">
                        <u>U</u>
                    </button>

                    <button type="button" data-command="strikeThrough">
                        <s>ab</s>
                    </button>

                    <span class="font-size-label">Размер текста</span>

                    <div class="note-size-control">

                        <select id="note-font-size" aria-label="Размер текста">
                            <option value="10">10</option>
                            <option value="12" selected>12</option>
                            <option value="14">14</option>
                            <option value="18">18</option>
                            <option value="24">24</option>
                        </select>

                        <span class="note-size-arrows" aria-hidden="true">
                            <span class="arrow-up"></span>
                            <span class="arrow-down"></span>
                        </span>

                    </div>

                </div>

                <button type="submit" class="note-done-btn">
                    Готово
                </button>

            </div>

            <!-- Поле заметки -->
            <div
                class="note-editor"
                id="note-editor"
                contenteditable="true"
                data-placeholder=""
            ></div>

        </form>
    `;

    const form = document.getElementById("note-form");
    const editor = document.getElementById("note-editor");


    // Форматирование текста
    document.querySelectorAll("[data-command]").forEach(button => {

        button.addEventListener("mousedown", function(event) {
            event.preventDefault();
        });

        button.addEventListener("click", function() {

            document.execCommand(this.dataset.command, false, null);

            editor.focus();
        });

    });


// ========================================
// ИЗМЕНЕНИЕ РАЗМЕРА ТЕКСТА
// ========================================

const fontSizeSelect = document.getElementById("note-font-size");

let savedRange = null;


// Запоминаем выделенный текст
function rememberSelection() {

    const selection = window.getSelection();

    if (!selection || selection.rangeCount === 0) {
        return;
    }

    const range = selection.getRangeAt(0);

    if (editor.contains(range.commonAncestorContainer)) {
        savedRange = range.cloneRange();
    }
}


// Сохраняем выделение во время работы с редактором
editor.addEventListener("mouseup", rememberSelection);
editor.addEventListener("keyup", rememberSelection);
editor.addEventListener("input", rememberSelection);


// Запоминаем выделение перед открытием списка размеров
fontSizeSelect.addEventListener("mousedown", rememberSelection);


// Применяем выбранный размер
fontSizeSelect.addEventListener("change", function() {

        const size = Number(this.value);

        if (
            !savedRange ||
            !editor.contains(savedRange.commonAncestorContainer)
        ) {
            editor.focus();
            return;
        }

        editor.focus();

        const selection = window.getSelection();

        selection.removeAllRanges();
        selection.addRange(savedRange);

        const range = selection.getRangeAt(0);

        const span = document.createElement("span");
        span.style.fontSize = size + "px";


        // Если текст выделен
        if (!range.collapsed) {

            const selectedContent = range.extractContents();

            span.appendChild(selectedContent);
            range.insertNode(span);

            // Сохраняем выделение
            const newRange = document.createRange();

            newRange.selectNodeContents(span);

            selection.removeAllRanges();
            selection.addRange(newRange);

            savedRange = newRange.cloneRange();

        }

        // Если курсор просто установлен в тексте
        else {

            const marker = document.createTextNode("\u200B");

            span.appendChild(marker);
            range.insertNode(span);

            const newRange = document.createRange();

            newRange.setStart(marker, marker.length);
            newRange.collapse(true);

            selection.removeAllRanges();
            selection.addRange(newRange);

            savedRange = newRange.cloneRange();
        }

    });

    // Сохранение заметки
    form.addEventListener("submit", function(event) {

        event.preventDefault();

        const content = editor.innerText.replace(/\u200B/g, "").trim();

        if (!content) {
            editor.focus();
            return;
        }

        // Первая строка становится названием
        const lines = content.split("\n");

        const title = lines.shift().trim();
        const text = lines.join("\n").trim();

        const newNote = {
            id: Date.now(),
            title: title,
            text: text,
            content: editor.innerHTML.replace(/\u200B/g, ""),
            date: new Date().toLocaleDateString("ru-RU")
        };

        notes.push(newNote);

        saveNotes();

        renderNotes();
    });

}


// ========================================
// ЗАПУСК
// ========================================

// Показываем первое состояние при загрузке файла
renderNotes();