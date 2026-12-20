const main = document.querySelector('.workspace-content');
const kind = location.hash.slice(1);
const tasks = kind === 'tasks';
window.addEventListener('hashchange', () => location.reload());
async function render() {
  if (['alerts','favorites'].includes(kind)) return renderActivity(main,kind);
  if (['files','projects','new-project','chat','documents','team-tasks'].includes(kind)) {
    return renderTeam(main,kind);
  }
  const profile = await api('profile');
  if (!['notes','tasks'].includes(kind)) {
    main.querySelector('h1').textContent = 'Привет, ' + profile.name + '! С чего начнём?';
    return;
  }
  main.classList.add('entries');
  main.replaceChildren();
  const title = document.createElement('h1');
  title.textContent = tasks ? 'Мои задачи' : 'Мои заметки';
  main.append(title);
  function editor(item) {
    const row = document.createElement('form');
    const input = document.createElement('textarea');
    input.placeholder = tasks ? 'Введите задачу' : 'Введите заметку';
    input.setAttribute('aria-label',input.placeholder);
    input.value = item?.content || '';
    input.maxLength = 10000;
    input.required = true;
    const done = document.createElement('input');
    done.type = 'checkbox';
    done.checked = !!item?.done;
    done.setAttribute('aria-label','Выполнено');
    if (tasks && item) row.append(done);
    const save = document.createElement('button');
    save.textContent = item ? 'Сохранить' : 'Добавить';
    row.append(input, save);
    const error = document.createElement('p');
    error.role = 'alert';
    async function update(method) {
      row.inert = true;
      try {
        const result = await api(item ? kind+'/'+item.id : kind,method,{content:input.value,done:done.checked});
        if (!item) {row.after(editor(result)); input.value = ''}
        else if (method === 'DELETE') row.remove();
        else {item = result; input.value = result.content}
        error.textContent = method === 'DELETE' ? '' : 'Сохранено';
      } catch (e) {done.checked = !!item?.done; error.textContent = e.message}
      finally {row.inert = false}
    }
    row.onsubmit = event => {event.preventDefault(); update(item?'PUT':'POST')};
    if (item) {
      done.onchange = () => update('PUT');
      row.append(star('personal',item));
      focusEntry(row,item.id);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Удалить';
      remove.onclick = () => {if (confirm('Удалить запись?')) update('DELETE')};
      row.append(remove);
    }
    row.append(error);
    return row;
  }
  const items = await api(kind);
  main.append(editor(),...items.map(editor));
}
render().catch(error => {main.textContent = error.message});
