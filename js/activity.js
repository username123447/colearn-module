const bell = document.querySelector('[aria-label="Уведомления"]');
bell.onclick = () => location.assign('workspace.html#alerts');
document.querySelector('[aria-label="Избранное"]').onclick = () => location.assign('workspace.html#favorites');

async function refreshBell() {
  const alerts = await api('alerts');
  const count = alerts.filter(row=>!row.seen).length;
  bell.dataset.count = count || '';
  bell.title = count ? 'Непрочитанных: '+count : 'Уведомления';
  return alerts;
}
refreshBell().catch(()=>{});
setInterval(()=>{if (!document.hidden) refreshBell().catch(()=>{})},30000);

function star(scope,item) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'star';
  function paint() {
    button.textContent = item.favorite ? '★' : '☆';
    button.title = item.favorite ? 'Убрать из избранного' : 'В избранное';
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-pressed',String(!!item.favorite));
  }
  paint();
  button.onclick = async () => {
    button.disabled = true;
    try {
      const result = await api('favorites/'+scope+'/'+item.id,'PUT',{favorite:!item.favorite});
      item.favorite = result.favorite;
      paint();
    } catch (error) {alert(error.message)}
    finally {button.disabled = false}
  };
  return button;
}

function focusEntry(node,id) {
  if (sessionStorage.getItem('focusEntry') !== String(id)) return;
  sessionStorage.removeItem('focusEntry');
  node.open = true;
  node.classList.add('highlight');
  requestAnimationFrame(()=>node.scrollIntoView({block:'center'}));
}

async function renderActivity(main,kind) {
  const alerts = kind==='alerts';
  const rows = alerts ? await refreshBell() : await api('favorites');
  main.classList.add('team');
  main.replaceChildren();
  const heading = document.createElement('h1');
  heading.textContent = alerts?'Уведомления':'Избранное';
  main.append(heading);
  const empty = document.createElement('p');
  empty.textContent = alerts?'Новых событий пока нет':'Нажмите ☆ рядом с записью, чтобы сохранить её здесь.';
  empty.hidden = rows.length>0;
  main.append(empty);
  if (alerts && rows.some(row=>!row.seen)) {
    const read = document.createElement('button');
    read.textContent = 'Отметить все как прочитанные';
    read.onclick = async()=>{
      try {await api('alerts/read','POST',{through:rows[0].id}); location.reload()}
      catch (error) {alert(error.message)}
    };
    main.append(read);
  }
  const names = {chat:'Чат',documents:'Документ',tasks:'Задача',files:'Файл',notes:'Заметка'};
  for (const row of rows) {
    const line = document.createElement('article');
    const link = document.createElement('a');
    link.href = '#'+(row.project && row.kind==='tasks'?'team-tasks':row.kind);
    const date = alerts?' · '+new Date(row.created).toLocaleString('ru-RU'):'';
    link.textContent = (alerts && !row.seen?'● ':'')+(row.project_name || 'Личное')+
      ' · '+names[row.kind]+date+' — '+row.title;
    link.onclick = ()=>{
      if (row.project) sessionStorage.setItem('project',row.project);
      if (row.kind!=='chat') sessionStorage.setItem('focusEntry',row.item || row.id);
    };
    line.append(link);
    if (!alerts) {
      const remove = star(row.project?'team':'personal',{...row,favorite:true});
      const toggle = remove.onclick;
      remove.onclick = async()=>{
        await toggle();
        if (remove.getAttribute('aria-pressed')==='false') line.remove();
        empty.hidden = !!main.querySelector('article');
      };
      line.prepend(remove);
    }
    main.append(line);
  }
}
