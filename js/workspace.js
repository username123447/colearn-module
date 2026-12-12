// Получаем сохранённую тему
const savedTheme = localStorage.getItem("theme");

// Если тема сохранена, применяем её
if (savedTheme) {
    document.documentElement.dataset.theme = savedTheme;
}