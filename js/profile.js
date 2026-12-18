const form = document.querySelector('#profile-form');
const controls = form.querySelector('.profile-controls');
const statusLine = document.querySelector('#profile-status');
const avatar = document.querySelector('#profile-avatar');
const preview = document.querySelector('#avatar-preview');
let saved;
let photo;
function restore() {
  for (const field of form.querySelectorAll('[name]')) {
    field.value = saved[field.name];
    field.readOnly = true;
  }
  photo = saved.avatar;
  preview.hidden = !photo;
  if (photo) preview.src = photo;
  else preview.removeAttribute('src');
  avatar.value = '';
  controls.hidden = true;
  statusLine.textContent = '';
}
form.querySelectorAll('[data-edit]').forEach(button => {
  button.onclick = () => {
    const field = document.getElementById(button.dataset.edit);
    field.readOnly = false;
    controls.hidden = false;
    statusLine.textContent = '';
    field.focus();
  };
});
avatar.onchange = () => {
  const file = avatar.files[0];
  if (!file) return;
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 5242880) {
    statusLine.textContent = 'Выберите PNG, JPEG или WebP до 5 МБ';
    avatar.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (avatar.files[0] !== file) return;
    photo = reader.result;
    preview.src = photo;
    preview.hidden = false;
    controls.hidden = false;
    statusLine.textContent = '';
  };
  reader.onerror = () => {statusLine.textContent = 'Не удалось прочитать файл'};
  reader.readAsDataURL(file);
};
form.onsubmit = async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  form.inert = true;
  try {
    saved = await api('profile','PUT',{...values,avatar:photo});
    restore();
    statusLine.textContent = 'Профиль сохранён';
  } catch (error) {statusLine.textContent = error.message}
  finally {form.inert = false}
};
document.querySelector('#profile-cancel').onclick = restore;
document.querySelector('#logout').onclick = async () => {
  try {await api('logout','POST'); location.replace('/')}
  catch (error) {statusLine.textContent = error.message}
};
api('profile').then(data => {
  saved = data;
  restore();
  form.inert = false;
}).catch(error => {statusLine.textContent = error.message});
