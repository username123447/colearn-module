// Переключатель светлой/тёмной темы. Выбор запоминается в браузере.
(function () {
  var root = document.documentElement;
  var btn = document.querySelector('.btn-theme');
  var label = document.querySelector('.theme-label');

  function apply(theme) {
    root.setAttribute('data-theme', theme);
    if (label) label.textContent = theme === 'dark' ? 'Светлая тема' : 'Тёмная тема';
  }

  var saved = null;
  try { saved = localStorage.getItem('theme'); } catch (e) {}
  apply(saved === 'dark' ? 'dark' : 'light');

  if (btn) {
    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      apply(next);
      try { localStorage.setItem('theme', next); } catch (e) {}
    });
  }
})();
