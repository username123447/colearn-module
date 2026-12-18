const dialog = document.querySelector('#auth');
const form = dialog.querySelector('form');
const login = document.querySelector('.btn-login');
const start = document.querySelector('.btn-start');
const message = dialog.querySelector('p');
const toggle = dialog.querySelector('#toggle');
let register = false;
function mode(value) {
  register = value;
  form.elements.name.hidden = !register;
  form.elements.name.required = register;
  form.elements.password.autocomplete = register ? 'new-password' : 'current-password';
  form.querySelector('h2').textContent = register ? 'Регистрация' : 'Вход в SYNCLY';
  form.querySelector('[type=submit]').textContent = register ? 'Создать аккаунт' : 'Войти';
  toggle.textContent = register ? 'Уже есть аккаунт? Войти' : 'Зарегистрироваться';
  message.textContent = '';
}
function openAuth(value) {
  mode(value);
  dialog.showModal();
}
login.onclick = () => openAuth(false);
start.onclick = event => {event.preventDefault(); openAuth(true)};
toggle.onclick = () => mode(!register);
dialog.querySelector('#close').onclick = () => dialog.close();
dialog.onclose = () => form.reset();
form.onsubmit = async event => {
  event.preventDefault();
  const button = form.querySelector('[type=submit]');
  button.disabled = true;
  try {
    await api(register?'register':'login','POST',Object.fromEntries(new FormData(form)));
    location.assign(start.href);
  } catch (error) { message.textContent = error.message; }
  finally {button.disabled = false}
};
api('profile').then(() => {
  start.onclick = null;
  login.textContent = 'Профиль';
  login.onclick = () => location.assign('/pages/profile.html');
}).catch(() => {
  if (location.search === '?login') openAuth(false);
});
