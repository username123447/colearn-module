// Получаем сохранённую тему
const savedTheme = localStorage.getItem("theme");

// Если тема сохранена, применяем её
if (savedTheme) {
    document.documentElement.dataset.theme = savedTheme;
}

// Получаем все кнопки вкладок и все экраны
const tabButtons = document.querySelectorAll(".sidebar-link");
const tabContents = document.querySelectorAll(".tab-content");

tabButtons.forEach(button => {
    button.addEventListener("click", function() {

        // Убираем активное состояние у всех кнопок
        tabButtons.forEach(btn => btn.classList.remove("active"));

        // Скрываем все экраны
        tabContents.forEach(tab => tab.classList.remove("active"));

        // Выделяем выбранную кнопку
        this.classList.add("active");

        // Показываем нужный экран
        const tabId = this.dataset.tab;
        document.getElementById(tabId).classList.add("active");

        // Если ни один раздел не активен, показываем приветствие
        if (!document.querySelector(".tab-content.active")) {
            document.getElementById("welcome").classList.add("active");
        }

    });
});