/* ========================================
   ЗАМЕТКИ: ДАННЫЕ И РЕДАКТОР
======================================== */

// Место на странице, куда рисуются заметки
const notesContainer = document.getElementById("notes-container");


// ----- Данные (хранятся в браузере) -----

function loadNotes() {
    try {
        const savedNotes = JSON.parse(localStorage.getItem("notes"));
        return Array.isArray(savedNotes) ? savedNotes : [];
    } catch (error) {
        return [];
    }
}

let notes = loadNotes();

function saveNotes() {
    localStorage.setItem("notes", JSON.stringify(notes));
}

// Защита: пользовательский текст нельзя выполнить как код
function escapeHTML(text) {
    return String(text).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[char]);
}


// ----- Редактор заметки -----
// note — необязательный параметр: если передана заметка, редактируем её

function showNoteForm(note) {

    notesContainer.innerHTML = `
        <form class="note-form" id="note-form">

            <div class="note-toolbar">

                <div class="note-formatting">

                    <button type="button" data-command="bold"><b>B</b></button>
                    <button type="button" data-command="italic"><i>I</i></button>
                    <button type="button" data-command="underline"><u>U</u></button>
                    <button type="button" data-command="strikeThrough"><s>ab</s></button>

                    <span class="font-size-label">Размер текста</span>

                    <div class="note-size-control">

                        <span class="note-size-value" id="note-size-value">12</span>

                        <select id="note-font-size" aria-label="Размер текста">
                            <option value="10">10</option>
                            <option value="12" selected>12</option>
                            <option value="14">14</option>
                            <option value="18">18</option>
                            <option value="24">24</option>
                        </select>

                        <span class="note-size-arrows" aria-hidden="true">
                            <img class="arrow-up" src="../img/icon-sort-down-light.svg" alt="">
                            <img class="arrow-down" src="../img/icon-sort-down-light.svg" alt="">
                        </span>

                    </div>

                </div>

                <button type="submit" class="note-done-btn">Готово</button>

            </div>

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
    const fontSizeSelect = document.getElementById("note-font-size");
    const sizeValue = document.getElementById("note-size-value");

    // Редактирование существующей заметки: подставляем её текст
    if (note) {
        editor.innerHTML = safeHTML(note.content);
    }


    // ----- Кнопки B / I / U / ab -----

    document.querySelectorAll("[data-command]").forEach(button => {

        // не даём кнопке забрать выделение у текста
        button.addEventListener("mousedown", function(event) {
            event.preventDefault();
        });

        button.addEventListener("click", function() {
            document.execCommand(this.dataset.command, false, null);
            editor.focus();
            updateToolbarState();
        });
    });


    // ----- Размер текста -----

    let savedRange = null;

    // число в «окошке» размера показывает выбранное значение
    function showSize() {
        sizeValue.textContent = fontSizeSelect.value;
    }

    // запоминаем выделенный текст (при выборе из списка выделение пропадает)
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

    editor.addEventListener("mouseup", rememberSelection);
    editor.addEventListener("keyup", rememberSelection);
    editor.addEventListener("input", rememberSelection);
    fontSizeSelect.addEventListener("mousedown", rememberSelection);

    fontSizeSelect.addEventListener("change", function() {

        showSize();

        const size = Number(this.value);

        if (!savedRange || !editor.contains(savedRange.commonAncestorContainer)) {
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

        if (!range.collapsed) {

            // выделен текст: оборачиваем его в span с нужным размером
            span.appendChild(range.extractContents());
            range.insertNode(span);

            const newRange = document.createRange();
            newRange.selectNodeContents(span);

            selection.removeAllRanges();
            selection.addRange(newRange);
            savedRange = newRange.cloneRange();

        } else {

            // просто курсор: новый размер действует для следующего набранного текста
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


    // ----- Индикатор выбранного форматирования -----

    function updateToolbarState() {

        const selection = window.getSelection();

        if (
            !selection ||
            selection.rangeCount === 0 ||
            !editor.contains(selection.anchorNode)
        ) {
            return;
        }

        // подсвечиваем B / I / U / ab, действующие у курсора или в выделении
        document.querySelectorAll("[data-command]").forEach(button => {

            let active = false;

            try {
                active = document.queryCommandState(button.dataset.command);
            } catch (error) {}

            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", active);
        });

        // показываем размер текста под курсором (если такой есть в списке)
        const node = selection.anchorNode;
        const element = node.nodeType === 1 ? node : node.parentElement;
        const size = String(Math.round(parseFloat(getComputedStyle(element).fontSize)));

        if ([...fontSizeSelect.options].some(option => option.value === size)) {
            fontSizeSelect.value = size;
            showSize();
        }
    }

    editor.addEventListener("keyup", updateToolbarState);
    editor.addEventListener("mouseup", updateToolbarState);
    editor.addEventListener("input", updateToolbarState);
    editor.addEventListener("focus", updateToolbarState);


    // ----- Кнопка «Готово» -----

    form.addEventListener("submit", function(event) {

        event.preventDefault();

        const content = editor.innerText.replace(/\u200B/g, "").trim();

        if (!content) {
            editor.focus();
            return;
        }

        // дальше работает notes-list.js: вопрос «Хотите сохранить?» и так далее
        finishNote(editor, note);
    });
}