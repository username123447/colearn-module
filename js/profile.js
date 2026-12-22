// Демонстрация формы без сервера: персональные данные не записываются в хранилище.
(function () {
  const form = document.getElementById('profile-form');
  const controls = form.querySelector('.profile-controls');
  const status = document.getElementById('profile-status');
  const fields = Array.from(form.querySelectorAll('[name]'));
  const avatar = document.getElementById('profile-avatar');
  const preview = document.getElementById('avatar-preview');
  let saved = fields.map(field => field.value);
  let savedAvatar = null;
  let currentAvatar = null;
  const urls = new Set();

  function finishEditing() {
    fields.forEach(field => { field.readOnly = true; });
    controls.hidden = true;
  }
  function showAvatar(url) {
    if (url) preview.src = url;
    else preview.removeAttribute('src');
    preview.hidden = !url;
  }
  form.querySelectorAll('[data-edit]').forEach(button => {
    button.addEventListener('click', () => {
      const field = document.getElementById(button.dataset.edit);
      field.readOnly = false;
      controls.hidden = false;
      status.textContent = '';
      field.focus();
    });
  });
  avatar.addEventListener('change', () => {
    const file = avatar.files[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      status.textContent = 'Выберите PNG, JPEG или WebP размером до 5 МБ.';
      avatar.value = '';
      return;
    }
    currentAvatar = URL.createObjectURL(file);
    urls.add(currentAvatar);
    showAvatar(currentAvatar);
    controls.hidden = false;
    status.textContent = '';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (fields.some(field => field.required && !field.value.trim())) {
      status.textContent = 'Заполните ФИО и почту.';
      return;
    }
    saved = fields.map(field => field.value.trim());
    fields.forEach((field, index) => { field.value = saved[index]; });
    savedAvatar = currentAvatar;
    finishEditing();
    status.textContent = 'Изменения применены в этой демонстрации.';
  });
  document.getElementById('profile-cancel').addEventListener('click', () => {
    fields.forEach((field, index) => { field.value = saved[index]; });
    currentAvatar = savedAvatar;
    showAvatar(currentAvatar);
    avatar.value = '';
    finishEditing();
    status.textContent = 'Изменения отменены.';
  });
  window.addEventListener('pagehide', () => urls.forEach(url => URL.revokeObjectURL(url)));
})();
