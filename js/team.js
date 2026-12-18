async function renderTeam(root, route) {
  const section = route === 'team-tasks' ? 'tasks' : route;
  const labels = {files:'Файлы',chat:'Чат',documents:'Документы',tasks:'Задачи'};
  const projects = await api('projects');
  const current = projects.find(p=>String(p.id)===sessionStorage.getItem('project')) || projects[0];
  root.classList.add('team');
  root.replaceChildren();
  function add(parent,tag,label='',props={}) {
    const node = document.createElement(tag);
    node.textContent = label;
    Object.assign(node,props);
    parent.append(node);
    return node;
  }
  function field(parent,placeholder,maxLength,tag='input') {
    const node = add(parent,tag,'',{placeholder,maxLength,required:true});
    node.setAttribute('aria-label',placeholder);
    return node;
  }
  function submit(form,label,action) {
    const button = add(form,'button',label);
    const status = add(form,'p','',{role:'alert'});
    form.onsubmit = async event => {
      event.preventDefault();
      button.disabled = true;
      status.textContent = '';
      try {await action(status)}
      catch (err) {status.textContent = err.message}
      finally {button.disabled = false}
    };
  }
  function select(id) {
    sessionStorage.setItem('project',id);
    location.reload();
  }
  const top = add(root,'div','',{className:'team-top'});
  add(top,'h1',labels[section] || 'Проекты');
  if (current) {
    const picker = add(top,'select');
    picker.setAttribute('aria-label','Текущий проект');
    for (const p of projects) add(picker,'option',p.title,{value:p.id,selected:p.id===current.id});
    picker.onchange = () => select(picker.value);
  }
  if (!current || !labels[section]) {
    if (!current) add(root,'p','Создайте первый проект или введите код от владельца.');
    const form = add(root,'form');
    const title = field(form,'Название проекта',100);
    if (route==='new-project') title.focus();
    submit(form,'Создать проект',async()=>{
      select((await api('projects','POST',{title:title.value})).id);
    });
    const join = add(root,'form');
    const code = field(join,'Код приглашения',64);
    submit(join,'Присоединиться',async()=>{
      select((await api('projects/join','POST',{code:code.value})).id);
    });
    if (!current) return;
  }
  const base = 'projects/'+current.id+'/';
  const members = await api(base+'members');
  const me = members.find(m=>m.me);
  if (!labels[section]) {
    add(root,'h2',current.title);
    const nav = add(root,'nav');
    for (const [key,label] of Object.entries(labels)) {
      add(nav,'a',label,{href:key==='tasks'?'#team-tasks':'#'+key});
    }
    add(root,'h3','Участники · '+members.length);
    for (const m of members) add(root,'p',m.name+' #'+m.id+(m.me?' (вы)':''));
    if (current.owner) {
      const invite = add(root,'form');
      add(invite,'small','Код для одного участника действует сутки. Новый код отменяет предыдущий.');
      submit(invite,'Получить код',async status=>{
        status.textContent = (await api(base+'invite','POST')).code;
      });
    }
    return;
  }
  const path = base+section;
  const time = item => new Date(item.created).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});
  if (section==='chat') {
    const log = add(root,'div','',{className:'chat-log',role:'log'});
    const form = add(root,'form');
    const input = field(form,'Сообщение',4000);
    const notice = add(root,'small');
    let last = 0;
    async function refresh() {
      const rows = await api(path);
      const scroll = log.scrollHeight-log.scrollTop-log.clientHeight < 60;
      for (const row of rows) {
        if (row.id<=last) continue;
        const line = add(log,'article');
        add(line,'small',row.name+' #'+row.author+' · '+time(row));
        add(line,'p',row.content);
        last = row.id;
      }
      while (log.childElementCount>100) log.firstChild.remove();
      if (scroll) log.scrollTop = log.scrollHeight;
      notice.textContent = '';
    }
    submit(form,'Отправить',async()=>{
      const content = input.value;
      await api(path,'POST',{content});
      if (input.value===content) input.value='';
      input.focus();
      await refresh();
      log.scrollTop=log.scrollHeight;
    });
    await refresh();
    setInterval(()=>{
      if (!document.hidden) refresh().catch(error=>{notice.textContent=error.message});
    },4000);
    return;
  }
  if (section==='files') {
    const form = add(root,'form');
    const input = add(form,'input','',{type:'file',required:true});
    input.setAttribute('aria-label','Выберите файл');
    add(form,'small','До 10 МБ. Файл увидят все участники проекта.');
    submit(form,'Загрузить',async()=>{
      const file = input.files[0];
      if (!file?.size || file.size>10485760) throw new Error('Выберите непустой файл до 10 МБ');
      const response = await fetch('/api/'+path,{method:'POST',body:file,headers:{
        'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name)
      }});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      location.reload();
    });
    for (const item of await api(path)) {
      const row = add(root,'article');
      row.append(star('team',item));
      add(row,'a',item.title,{href:'/api/'+path+'/'+item.id,download:item.title});
      add(row,'small',' · '+item.name+' · '+time(item));
      if (current.owner || me.id===item.author) {
        const remove = add(row,'button','Удалить');
        remove.onclick = async()=>{
          if (!confirm('Удалить файл для всей команды?')) return;
          try {await api(path+'/'+item.id,'DELETE',{version:item.version}); row.remove()}
          catch (error) {alert(error.message)}
        };
      }
      focusEntry(row,item.id);
    }
    return;
  }
  const tasks = section==='tasks';
  function editor(item) {
    const box = document.createElement('details');
    box.open = !item;
    const summary = add(box,'summary');
    function describe() {
      if (!item) summary.textContent = tasks?'Новая задача':'Новый документ';
      else {
        const person = members.find(m=>m.id===item.assignee);
        summary.textContent = (item.done?'✓ ':'')+item.title+(person?' · '+person.name+' #'+person.id:'');
      }
    }
    describe();
    const form = add(box,'form');
    if (item) {
      form.append(star('team',item));
      focusEntry(box,item.id);
    }
    const title = field(form,'Название',150);
    title.value = item?.title || '';
    const content = field(form,tasks?'Описание':'Текст документа',tasks?4000:40000,'textarea');
    content.required = false;
    content.rows = tasks?3:8;
    content.value = item?.content || '';
    let person,done;
    if (tasks) {
      person = add(form,'select');
      person.setAttribute('aria-label','Исполнитель');
      add(person,'option','Без исполнителя',{value:''});
      for (const m of members) add(person,'option',m.name+' #'+m.id,{value:m.id,selected:m.id===item?.assignee});
      done = add(add(form,'label','Выполнено '),'input','',{type:'checkbox',checked:!!item?.done});
    }
    const remove = item && (current.owner || me.id===item.author)
      ? add(form,'button','Удалить',{type:'button'}) : null;
    submit(form,item?'Сохранить':'Добавить',async status=>{
      const data = {title:title.value,content:content.value,version:item?.version,
        done:!!done?.checked,assignee:Number(person?.value)||null};
      if (item) {
        item = await api(path+'/'+item.id,'PUT',data);
        describe();
        status.textContent = 'Сохранено';
      } else {
        const created = await api(path,'POST',data);
        box.after(editor(created));
        form.reset();
      }
    });
    if (remove) remove.onclick = async()=>{
      if (!confirm('Удалить запись для всей команды?')) return;
      try {await api(path+'/'+item.id,'DELETE',{version:item.version}); box.remove()}
      catch (error) {form.querySelector('p').textContent=error.message}
    };
    return box;
  }
  const items = await api(path);
  root.append(editor(),...items.map(editor));
}
