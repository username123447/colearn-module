const themeButton = document.getElementById("theme-toggle");
const themeText = document.getElementById("theme-text");

const logo = document.querySelector(".logo");
const logoName = document.querySelector(".logo-name");

const themeIcon = document.querySelector(".theme-icon img");


themeButton.addEventListener("click", function() {

    const currentTheme = document.documentElement.dataset.theme;

    const newTheme = currentTheme === "light" ? "dark" : "light";

    document.documentElement.dataset.theme = newTheme;

    localStorage.setItem("theme", newTheme);

    const isDark = newTheme === "dark";

    themeText.textContent = isDark ? "Светлая тема" : "Тёмная тема";

    logo.src = isDark ? logo.dataset.dark : logo.dataset.light;
    logoName.src = isDark ? logoName.dataset.dark : logoName.dataset.light;

    themeIcon.src = isDark ? themeIcon.dataset.dark : themeIcon.dataset.light;

});
