import {io} from 'socket.io-client';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('registration, persistence, logout and private records', {timeout:60000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'syncly-'));
  let child, url;
  async function start(mode='test') {
    child = spawn(process.execPath,['server.js'],{
      env:{...process.env,DATABASE_URL:'',DATA_DIR:dir,PORT:'0',BIND_ADDRESS:'127.0.0.1',NODE_ENV:mode},
      stdio:['ignore','pipe','inherit']
    });
    const [output] = await Promise.race([
      once(child.stdout,'data'),
      once(child,'exit').then(([code]) => {throw new Error('Сервер завершился при запуске, код '+code)})
    ]);
    url = output.toString().trim();
  }
  async function stop() {
    if (child.exitCode === null && !child.signalCode) {
      const exit = once(child,'exit');
      child.kill();
      await exit;
    }
  }
  t.after(async()=>{await stop(); await rm(dir,{recursive:true,force:true})});
  await start();
  async function call(path,method='GET',body={},cookie='',code=200) {
    const res = await fetch(url+'/api/'+path,{method,headers:{cookie,'Content-Type':'application/json'},
      body:method==='GET'?undefined:JSON.stringify(body)});
    assert.equal(res.status,code,path+' '+method);
    return res.status===204 ? res.headers.get('set-cookie')?.split(';')[0] : res.json();
  }
  await t.test('Swagger UI, OpenAPI contracts and executable examples',async()=>{
    const page = await fetch(url+'/api/docs');
    assert.equal(page.status,200);
    assert.match(await page.text(),/swagger-ui-bundle\.js/);
    for (const asset of ['swagger-ui.css','swagger-ui-bundle.js','init.js']) {
      const resource = await fetch(url+'/api/docs/'+asset);
      assert.equal(resource.status,200);
      assert.match(resource.headers.get('content-type'),/css|javascript/);
      await resource.arrayBuffer();
    }
    await call('docs/package.json','GET',{},'',401);
    const spec = await call('openapi.json');
    assert.equal(spec.openapi,'3.1.0');
    assert.equal(spec.components.securitySchemes.session.name,'syncly');
    assert.deepEqual(spec.security,[{session:[]}]);
    const operations = new Set();
    for (const [path,methods] of Object.entries(spec.paths)) {
      for (const [method,op] of Object.entries(methods)) {
        assert.ok(!operations.has(op.operationId));
        operations.add(op.operationId);
        assert.ok(Object.keys(op.responses).some(code=>code.startsWith('2')));
        const keys = [...path.matchAll(/\{(\w+)\}/g)].map(match=>match[1]);
        assert.deepEqual(op.parameters.filter(p=>p.in==='path' && p.required).map(p=>p.name),keys);
        if (op.security) assert.ok(['/health','/api/login','/api/logout','/api/register'].includes(path));
        if (method!=='get') assert.ok(op.requestBody.required);
      }
    }
    assert.equal(operations.size,96);
    const example = (path,method='post')=>spec.paths['/api/'+path][method].requestBody.content['application/json'].example;
    const cookie = await call('register','POST',example('register'),'',204);
    assert.equal((await call('profile','GET',{},cookie)).email,example('register').email);
    const task = await call('tasks','POST',example('tasks'),cookie,201);
    assert.equal(task.title,example('tasks').title);
    const upload = spec.paths['/api/tasks/{id}/files'].post;
    const filename = upload.parameters.find(p=>p.name==='X-File-Name').example;
    const file = await fetch(url+'/api/tasks/'+task.id+'/files',{method:'POST',headers:{
      cookie,'X-File-Name':filename,'Content-Type':Object.keys(upload.requestBody.content)[0]
    },body:'Test'});
    assert.equal(file.status,201);
    assert.equal((await file.json()).name,filename);
    const project = await call('projects','POST',example('projects'),cookie,201);
    const route = 'projects/'+project.id+'/tasks';
    const card = await call(route,'POST',example('projects/{project}/tasks'),cookie,201);
    await call(route+'/'+card.id,'DELETE',example('projects/{project}/tasks/{id}','delete'),cookie);
    await call('logout','POST',example('logout'),cookie,204);
    await call('profile','GET',{},cookie,401);
  });
  const user = {name:'Тест',email:'one@example.org',password:'test-password'};
  await call('profile','GET',{},'',401);
  const a = await call('register','POST',user,'',204);
  await call('register','POST',user,'',409);
  const b = await call('register','POST',{...user,email:'two@example.org'},'',204);
  const {id} = await call('projects','POST',{title:'Спринт'},a,201);
  const base = 'projects/'+id+'/';
  assert.equal((await call('projects','GET',{},a))[0].owner,true);
  assert.deepEqual(await call('projects','GET',{},b),[]);
  await call(base+'members','GET',{},b,404);
  await call(base+'chat','POST',{content:'test'},b,404);
  const invite = await call(base+'invite','POST',{},a);
  await call('projects/join','POST',invite,b);
  const c = await call('register','POST',{...user,email:'three@example.org'},'',204);
  await call('projects/join','POST',invite,c,400);
  await call(base+'invite','POST',{},b,403);
  const members = await call(base+'members','GET',{},b);
  assert.equal(members.length,2);
  const assignee = members.find(person=>person.me).id;
  await call(base+'tasks','POST',{title:'Task',assignee:999},a,400);
  const task = await call(base+'tasks','POST',{title:'Task',assignee},a,201);
  await call(base+'tasks/'+task.id,'PUT',{...task,done:true},b);
  assert.equal((await call(base+'tasks','GET',{},a))[0].done,true);
  const persisted = await call(base+'whiteboard/nodes','POST',{kind:'latex',x:0,y:-4,text:'x^2'},a,201);
  const message = await call(base+'chat','POST',{content:'Привет'},b,201);
  assert.equal((await call(base+'chat','GET',{},a))[0].content,'Привет');
  const doc = await call(base+'documents','POST',{title:'План',content:'1'},a,201);
  const path = base+'documents/'+doc.id;
  await call(path,'PUT',{...doc,content:'2'},c,404);
  const updated = await call(path,'PUT',{...doc,content:'2'},b);
  await call(path,'PUT',doc,a,409);
  await call(path,'DELETE',updated,b,409);
  await call(path,'DELETE',updated,a);
  const bytes = Buffer.from([0,255,42,128,22]);
  const upload = cookie=>fetch(url+'/api/'+base+'files',{method:'POST',
    headers:{cookie,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent('План.txt')},body:bytes});
  assert.equal((await upload(c)).status,404);
  const uploaded = await upload(a);
  assert.equal(uploaded.status,201);
  const file = (await uploaded.json()).id;
  const filePath = base+'files/'+file;
  assert.equal((await fetch(url+'/api/'+filePath,{headers:{cookie:c}})).status,404);
  const download = await fetch(url+'/api/'+filePath,{headers:{cookie:b}});
  assert.match(download.headers.get('content-disposition'),/^attachment/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  const favoritePath = 'favorites/team/'+file;
  await call(favoritePath,'PUT',{favorite:true},c,404);
  await call(favoritePath,'PUT',{favorite:true},b);
  assert.equal((await call('favorites','GET',{},b))[0].id,file);
  assert.deepEqual(await call('favorites','GET',{},a),[]);
  assert.deepEqual(await call('alerts','GET',{},c),[]);
  const alerts = await call('alerts','GET',{},b);
  assert.equal(alerts[0].item,file);
  await call('alerts/read','POST',{through:alerts[0].id},b,204);
  assert.ok((await call('alerts','GET',{},b)).every(row=>row.seen));
  assert.ok((await call('alerts','GET',{},a)).some(row=>!row.seen));
  await t.test('chat changes require author and current version',async () => {
    const route = base+'chat/'+message.id;
    const change = {content:'Всем привет!',version:message.version};
    await call(route,'PUT',change,a,409);
    await call(route,'DELETE',change,a,409);
    await call(route,'PUT',change,c,404);
    await call(route,'PUT',{...change,content:' '},b,400);
    const edited = await call(route,'PUT',change,b);
    assert.equal(edited.content,change.content);
    assert.equal(edited.version,message.version+1);
    await call(route,'PUT',change,b,409);
    await call(route,'DELETE',change,b,409);
    await call(route,'DELETE',{version:edited.version},b);
    assert.deepEqual(await call(base+'chat','GET',{},a),[]);
  });
  assert.ok((await call('alerts','GET',{},a)).every(row=>row.item!==message.id));
  await call(filePath,'DELETE',{version:1},b,409);
  await call(filePath,'DELETE',{version:1},a);
  assert.deepEqual(await call('favorites','GET',{},b),[]);
  const profile = {name:'Иван',email:user.email,about:'Привет!',avatar:''};
  await call('profile','PUT',profile,a);
  for (const kind of ['notes','tasks']) {
    const entry = await call(kind,'POST',{content:'private'},a,201);
    const path = kind+'/'+entry.id;
    assert.deepEqual(await call(kind,'GET',{},b),[]);
    await call(path,'PUT',entry,b,404);
    await call(path,'DELETE',{},b,404);
    await call(path,'PUT',{content:'saved',done:true},a);
  }
  await stop();
  await start();
  assert.equal((await call(base+'whiteboard','GET',{},a)).nodes[0].data.text,'x^2');
  assert.deepEqual(await call('profile','GET',{},a),profile);
  assert.equal((await call('tasks','GET',{},a))[0].done,true);
  const [note] = await call('notes','GET',{},a);
  assert.equal(note.content,'saved');
  await call('favorites/personal/'+note.id,'PUT',{favorite:true},b,404);
  await call('favorites/personal/'+note.id,'PUT',{favorite:true},a);
  assert.equal((await call('favorites','GET',{},a))[0].title,'saved');
  await call('notes/'+note.id,'DELETE',{},a);
  const draft = {title:'Конспект', annotation:'Лекция', content:'Текст',
    formatting:[{insert:'Текст',attributes:{bold:true,size:'18'}}]};
  const created = await call('notes','POST',draft,a,201);
  assert.ok(created.created_at);
  const route = 'notes/'+created.id;
  const editedNote = await call(route,'PUT',{...draft,title:'Правки'},a);
  assert.equal(editedNote.created_at,created.created_at);
  assert.deepEqual(editedNote.formatting,draft.formatting);
  await call(route,'PUT',{...draft,content:'Другой текст'},a,400);
  await call(route,'GET',{},b,404);
  await call(route,'GET',{},'',401);
  await call(route,'PUT',{...draft,formatting:[{insert:draft.content,attributes:{size:'999'}}]},a,400);
  const legacy = await call(route,'PUT',{content:draft.content,done:false},a);
  assert.deepEqual(legacy.formatting,draft.formatting);
  assert.equal(legacy.title,'Правки');
  assert.equal(legacy.annotation,draft.annotation);
  await stop();
  await start();
  assert.deepEqual(await call(route,'GET',{},a),legacy);
  const urlDoc = url+'/api/'+route+'/download';
  assert.equal((await fetch(urlDoc,{headers:{cookie:b}})).status,404);
  const word = await fetch(urlDoc,{headers:{cookie:a}});
  assert.equal(word.status,200);
  assert.equal(Buffer.from(await word.arrayBuffer()).toString('ascii',0,2),'PK');
  const plain = await call(route,'PUT',{content:'Новый текст',done:false},a);
  assert.equal(plain.formatting,null);
  await call(route,'DELETE',{},a);
  await call(route,'GET',{},a,404);
  await t.test('workspace notes preserve formatting without storing editor markup',async()=>{
    const view = '?view=workspace';
    const input = {id:Date.now(),date:'01.01.2000',title:'Проект',text:'ignored',annotation:'',
      content:'<div><b>А &amp; Б</b></div><div><span style="font-size: 18px"><i>Текст</i></span></div>'};
    const note = await call('notes'+view,'POST',input,a,201);
    assert.notEqual(note.id,input.id);
    assert.match(note.date,/^\d\d\.\d\d\.\d{4}$/);
    assert.equal(note.text,'А & Б\nТекст');
    assert.match(note.content,/<b>А &amp; Б<\/b>/);
    const path = 'notes/'+note.id;
    const raw = await call(path,'GET',{},a);
    assert.equal(raw.content,note.text);
    assert.deepEqual(raw.formatting.at(-1).attributes,{italic:true,size:'18'});
    await call(path+view,'PATCH',{annotation:'private'},b,404);
    const edited = await call(path+view,'PATCH',{annotation:'Важно'},a);
    assert.equal(edited.content,note.content);
    assert.equal(edited.annotation,'Важно');
    const safe = await call(path+view,'PUT',{content:'<img src="x"><script>bad</script><u>OK</u>&lt;b&gt;'},a);
    assert.equal(safe.content,'<u>OK</u>&lt;b&gt;');
    assert.deepEqual((await call('notes'+view,'GET',{},a)).find(n=>n.id===note.id),safe);
    await call(path+view,'PUT',{content:'<br>'},a,400);
    await call(path,'DELETE',{},a);
  });
  await t.test('workspace task dates, inline files, ownership and stale lists',async()=>{
    const view = '?view=workspace';
    const file = {name:'Тест.png',type:'image/png',dataUrl:'data:image/png;base64,iVBORw0KGgo='};
    const data = {id:Date.now(),title:'Задача',description:'Описание',dateFrom:'29.02.28',
      dateTo:'2028-03-01',done:false,files:[file]};
    const before = await call('tasks','GET',{},a);
    for (const change of [{dateFrom:'29.02.27'},{dateTo:'28.02.28'},{start_date:null},
      {files:Array(6).fill(file)},{files:[{...file,name:'../bad'}]},{files:[{...file,dataUrl:'bad'}]}])
      await call('tasks'+view,'POST',{...data,...change},a,400);
    assert.deepEqual(await call('tasks','GET',{},a),before);
    const tooLarge = 'data:application/octet-stream;base64,'+Buffer.alloc(700001).toString('base64');
    await call('tasks'+view,'POST',{...data,files:[{...file,dataUrl:tooLarge}]},a,400);
    const saved = await call('tasks'+view,'POST',data,a,201);
    const route = 'tasks/'+saved.id;
    assert.equal(saved.dateFrom,'29.02.28');
    assert.equal(saved.dateTo,'01.03.28');
    assert.equal(saved.files[0].dataUrl,file.dataUrl);
    const standard = await call(route,'GET',{},a);
    assert.equal(standard.start_date,'2028-02-29');
    assert.equal(standard.files[0].dataUrl,undefined);
    assert.equal((await call('tasks'+view,'GET',{},a))[0].files[0].dataUrl,undefined);
    await call(route+view,'GET',{},b,404);
    await call(route+view,'PUT',saved,b,404);
    await call(route+view,'PATCH',{files:[{id:saved.files[0].id+1}],fileIds:saved.fileIds},a,400);
    const updated = await call(route+view,'PUT',{...saved,dateTo:'',files:[...saved.files,file]},a);
    assert.equal(updated.dateTo,'');
    assert.equal(updated.files.length,2);
    assert.equal(updated.files[0].id,saved.files[0].id);
    await call(route+view,'PUT',{...saved,title:'Stale',files:[]},a,409);
    assert.deepEqual(await call(route+view,'GET',{},a),updated);
    const partial = await call(route+view,'PATCH',{files:[updated.files[1]],fileIds:updated.fileIds},a);
    assert.deepEqual(partial.fileIds,[updated.files[1].id]);
    const clean = await call(route+view,'PATCH',{files:[],fileIds:partial.fileIds},a);
    assert.deepEqual(clean.files,[]);
    await call(route,'DELETE',{},a);
  });
  await t.test('personal deadlines, attachments and account isolation',async () => {
    const data = {title:'Договориться о встрече',description:'С командой',start_date:'2028-02-28',due_date:'2028-02-29'};
    for (const invalid of [{title:' '},{due_date:'2027-02-29'},{start_date:'2028-03-01'},{done:1}]) {
      await call('tasks','POST',{...data,...invalid},a,400);
    }
    const createdTask = await call('tasks','POST',data,a,201);
    const route = 'tasks/'+createdTask.id;
    assert.equal(createdTask.content,data.title);
    assert.equal(createdTask.due_date,data.due_date);
    await call(route,'PATCH',{start_date:'2028-03-02'},a,400);
    await call(route,'PATCH',{done:true},b,404);
    await call(route,'GET',{},b,404);
    const saved = await call(route,'PUT',{content:'Встреча',done:true},a);
    assert.equal(saved.title,'Встреча');
    assert.equal(saved.description,data.description);
    assert.equal(saved.start_date,data.start_date);
    const attach = (cookie,name) => fetch(url+'/api/'+route+'/files',{method:'POST',
      headers:{cookie,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name)},body:bytes});
    assert.equal((await attach(b,'draft.txt')).status,404);
    assert.equal((await attach(a,'../draft.txt')).status,400);
    const upload = await attach(a,'План.txt');
    assert.equal(upload.status,201);
    const meta = await upload.json();
    const fileRoute = route+'/files/'+meta.id;
    const getFile = cookie => fetch(url+'/api/'+fileRoute,{headers:{cookie}});
    assert.equal((await getFile(b)).status,404);
    await call(fileRoute,'DELETE',{},b,404);
    await stop();
    await start();
    const detail = await call(route,'GET',{},a);
    assert.deepEqual(detail.files,[meta]);
    assert.deepEqual(Buffer.from(await (await getFile(a)).arrayBuffer()),bytes);
    await call(fileRoute,'DELETE',{},a);
    assert.equal((await getFile(a)).status,404);
    const cleared = await call(route,'PATCH',{due_date:null,start_date:null,done:false},a);
    assert.equal(cleared.due_date,null);
    assert.equal(cleared.done,false);
    await call(route,'DELETE',{},a);
    await call(route,'GET',{},a,404);
  });
  await t.test('Socket.IO: project rooms, reconnect and session revocation', {timeout:15000},async t => {
    function client(cookie,project,origin=url) {
      const socket = io(url,{
        transports:['websocket'],extraHeaders:{Cookie:cookie,Origin:origin},
        auth:{project},forceNew:true,autoConnect:false,reconnection:false
      });
      t.after(()=>socket.disconnect());
      return socket;
    }
    function next(socket,event) {
      return new Promise(resolve=>socket.once(event,resolve));
    }
    async function connect(socket,event='sync:ready') {
      const pending = next(socket,event);
      socket.connect();
      return pending;
    }
    const bundle = await fetch(url+'/socket.io/socket.io.js');
    assert.equal(bundle.status,200);
    assert.match(bundle.headers.get('content-type'),/javascript/);
    const unauthorized = await connect(client('',id),'connect_error');
    assert.match(unauthorized.message,/Войдите/);
    await connect(client(a,id,'https://other.invalid'),'connect_error');
    const owner = client(a,id);
    const member = client(b,id);
    const outsider = client(c,id);
    assert.deepEqual((await connect(owner)).projects,[id]);
    assert.deepEqual((await connect(member)).projects,[id]);
    const outside = await connect(outsider);
    assert.deepEqual(outside.projects,[]);
    assert.equal(outside.chat,undefined);
    assert.equal(outside.tasks,undefined);
    const leaks = [];
    outsider.onAny((event,data)=>leaks.push([event,data]));
    const joined = next(owner,'project:joined');
    const project = await call('projects','POST',{title:'Обсуждение'},a,201);
    assert.equal((await joined).project,project.id);
    const path = 'projects/'+project.id+'/';
    const invitation = await call(path+'invite','POST',{},a);
    const accepted = next(member,'project:joined');
    await call('projects/join','POST',invitation,b);
    assert.equal((await accepted).project,project.id);

    const sent = next(member,'chat:message');
    const alert = next(member,'alerts:changed');
    const msg = await call(path+'chat','POST',{content:'Старт'},a,201);
    assert.deepEqual(await sent,msg);
    assert.equal((await alert).project,project.id);
    const latest = (await call('alerts','GET',{},b))[0];
    const read = next(member,'alerts:read');
    await call('alerts/read','POST',{through:latest.id},b,204);
    assert.equal((await read).through,latest.id);
    const edited = next(member,'chat:updated');
    const text = await call(path+'chat/'+msg.id,'PUT',{content:'Начинаем',version:msg.version},a);
    assert.deepEqual(await edited,text);
    const removed = next(member,'chat:deleted');
    await call(path+'chat/'+msg.id,'DELETE',{version:text.version},a);
    assert.deepEqual(await removed,{id:msg.id,project:project.id});

    const created = next(member,'task:created');
    const work = await call(path+'tasks','POST',{title:'Ревью'},a,201);
    assert.deepEqual(await created,work);
    const updated = next(member,'task:updated');
    const assigned = await call(path+'tasks/'+work.id,'PUT',{...work,assignee,done:true},a);
    assert.deepEqual(await updated,assigned);
    member.auth = {project:project.id};
    member.io.reconnection(true).reconnectionDelay(500).randomizationFactor(0);
    const restored = next(member,'sync:ready');
    member.io.engine.close();
    const missed = await call(path+'chat','POST',{content:'Пока вас не было'},a,201);
    const snapshot = await restored;
    assert.deepEqual(snapshot.chat.map(row=>row.id),[missed.id]);
    assert.equal(snapshot.tasks[0].done,true);
    assert.equal(snapshot.alerts[0].item,missed.id);
    const deleted = next(member,'task:deleted');
    await call(path+'tasks/'+work.id,'DELETE',{version:assigned.version},a);
    assert.equal((await deleted).id,work.id);
    assert.deepEqual(leaks,[]);

    const boardPath = path+'whiteboard';
    const nodes = boardPath+'/nodes';
    const edges = boardPath+'/edges';
    const analytics = path+'analytics';
    await t.test('project progress, assignment, UTC deadlines and activity',async()=>{
      await call(analytics,'GET',{},c,404);
      await call(analytics+'?days=0','GET',{},a,400);
      assert.equal((await call(analytics,'GET',{},a)).tasks.progress,null);
      const late = await call(path+'tasks','POST',{title:'Late',due_date:'2000-01-01',confirm_past:true},a,201);
      const done = await call(path+'tasks','POST',{title:'Done',assignee,status:'done'},a,201);
      const report = await call(analytics+'?days=1','GET',{},b);
      assert.equal(report.tasks.progress,50);
      assert.equal(report.tasks.unassigned,1);
      assert.equal(report.tasks.overdue,1);
      assert.equal(report.members.find(m=>m.id===assignee).tasks.progress,100);
      assert.ok(report.activity.some(x=>x.kind==='tasks' && x.count>=2));
      for (const t of [late,done]) await call(path+'tasks/'+t.id,'DELETE',{version:t.version},a);
    });
    await t.test('whiteboard isolation, concurrent edits and linked task lifecycle',async()=>{
      const sticky = {kind:'sticky',x:12,y:-7,text:'Idea'};
      await call(boardPath,'GET',{},c,404);
      await call(nodes,'POST',{...sticky,x:'0'},a,400);
      await call(nodes,'POST',{...sticky,kind:'task',task:task.id,text:''},a,404);
      const change = next(member,'whiteboard:changed');
      const n = await call(nodes,'POST',sticky,a,201);
      assert.deepEqual((await change).row,n);
      const route = nodes+'/'+n.id;
      const writes = await Promise.all([a,b].map((cookie,x)=>fetch(url+'/api/'+route,{
        method:'PATCH',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify({x,version:1})
      })));
      assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
      await call(route,'PATCH',{version:2,kind:'task'},b,400);
      await call(route,'DELETE',{version:2},b,403);
      await call(base+'whiteboard/nodes/'+n.id,'PATCH',{version:2,y:100},a,404);
      const t = await call(path+'tasks','POST',{title:'Linked'},a,201);
      const card = {kind:'task',task:t.id,x:10,y:15};
      const linked = await call(nodes,'POST',card,b,201);
      await call(nodes,'POST',card,b,409);
      const pair = {source:n.id,target:linked.id};
      await call(edges,'POST',{...pair,target:persisted.id},a,409);
      await call(edges,'POST',{...pair,target:n.id},a,400);
      const edge = await call(edges,'POST',pair,a,201);
      await call(edges,'PATCH',{},a,404);
      await call(edges+'/'+edge.id,'PATCH',{version:1,label:'next'},b);
      const moved = await call(path+'tasks/'+t.id,'PATCH',{version:t.version,status:'review'},a);
      const snapshot = await call(boardPath,'GET',{},b);
      assert.equal(snapshot.nodes[1].card.status,'review');
      assert.equal(snapshot.edges[0].label,'next');
      await call(path+'tasks/'+t.id,'DELETE',{version:moved.version},a);
      await call(route,'DELETE',{version:2},a);
      assert.deepEqual(await call(boardPath,'GET',{},a),{nodes:[],edges:[]});
      assert.deepEqual(leaks,[]);
    });
    await t.test('kanban board, versions, history and attachments',async () => {
      const tasks = path+'tasks';
      const board = path+'kanban';
      assert.deepEqual((await call(board,'GET',{},a)).map(c=>c.total),[0,0,0,0]);
      await call(board,'GET',{},c,404);
      await call(tasks,'POST',{title:' '},a,400);
      await call(tasks,'POST',{title:'Date',due_date:'2030-02-29'},a,400);
      await call(tasks,'POST',{title:'Date',due_date:'2030-02-01',start_date:'2030-03-01'},a,400);
      await call(tasks,'POST',{title:'Priority',priority:'???'},a,400);
      const data = {title:'Проверка',priority:'high',due_date:'2000-01-01',request_id:'retry-1'};
      const warning = await call(tasks,'POST',data,a,409);
      assert.equal(warning.code,'past_deadline');
      const first = await call(tasks,'POST',{...data,confirm_past:true},a,201);
      assert.equal(first.status,'todo');
      assert.equal(first.assignee,null);
      assert.equal((await call(tasks,'POST',{...data,confirm_past:true},a)).id,first.id);
      const second = await call(tasks,'POST',{title:'Вторая',before_id:first.id},a,201);
      const [todo] = await call(board,'GET',{},a);
      assert.equal(todo.total,2);
      assert.deepEqual(todo.groups.find(g=>g.assignee===null).tasks.map(t=>t.id),[second.id,first.id]);
      const route = tasks+'/'+first.id;
      const change = (body,code=200)=>call(route,'PATCH',body,a,code);
      await change({status:'unknown',version:1},400);
      await change({status:'review',before_id:second.id,version:1},400);
      const doing = await change({status:'in_progress',assignee,version:1});
      assert.equal(doing.done,false);
      assert.equal((await call(board,'GET',{},b))[1].mine,1);
      assert.equal((await call(tasks+'?mine=true','GET',{},b))[0].id,first.id);
      assert.ok((await call('tasks/assigned','GET',{},b)).some(t=>t.id===first.id && t.due_date===data.due_date));
      assert.deepEqual(await call('tasks/assigned','GET',{},c),[]);
      const legacy = await call(route,'PUT',{title:'Правка',done:false,version:doing.version},b);
      assert.equal(legacy.status,'in_progress');
      assert.equal(legacy.priority,'high');
      assert.equal(legacy.due_date,data.due_date);
      await call(route+'/rating','PUT',{stars:4},a,409);
      const stale = await change({status:'review',version:doing.version});
      assert.equal(stale.conflict.previous_version,legacy.version);
      assert.equal(stale.status,'review');
      assert.equal(stale.title,'Правка');
      await call(route+'/rating','PUT',{stars:5},b,403);
      await call(route+'/rating','PUT',{stars:6},a,400);
      await call(route+'/rating','PUT',{stars:5},a);
      const stars = await call(route+'/rating','PUT',{stars:4},a);
      assert.deepEqual(stars,{average:4,count:1,mine:4});
      const saved = await change({version:stale.version,status:'done'});
      assert.ok(saved.done && saved.completed_at);
      const history = await call(route+'/history','GET',{},b);
      assert.equal(history[0].action,'insert');
      assert.deepEqual(history.at(-1).details.status,{from:'review',to:'done'});
      await call(route+'/history','GET',{},c,404);
      await call(base+'tasks/'+first.id,'GET',{},a,404);
      await call(route+'/comments','POST',{content:' '},a,400);
      const received = next(member,'task:comment');
      const comment = await call(route+'/comments','POST',{content:'Отлично'},a,201);
      assert.equal((await received).id,comment.id);
      for (const cookie of [a,b]) {
        const alerts = await call('alerts','GET',{},cookie);
        assert.equal(alerts.filter(row=>row.item===first.id && row.event==='comment').length,1);
      }
      const upload = await fetch(url+'/api/'+route+'/files',{method:'POST',
        headers:{cookie:a,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent('Результат.txt')},body:bytes});
      assert.equal(upload.status,201);
      const file = await upload.json();
      const filePath = route+'/files/'+file.id;
      const fetchFile = cookie=>fetch(url+'/api/'+filePath,{headers:{cookie}});
      assert.equal((await fetchFile(c)).status,404);
      assert.deepEqual(Buffer.from(await (await fetchFile(b)).arrayBuffer()),bytes);
      await call(filePath,'DELETE',{},b,404);
      const detail = await call(route,'GET',{},b);
      assert.equal(detail.comments[0].content,'Отлично');
      assert.deepEqual(detail.files,[file]);
      await call(filePath,'DELETE',{},a);
      assert.equal((await fetchFile(a)).status,404);
      await call(route,'DELETE',{version:1},a,409);
      await call(route,'DELETE',{version:saved.version},b,403);
      const reopened = await change({version:saved.version,status:'review'});
      assert.equal(reopened.completed_at,null);
      const reordered = await change({version:reopened.version,status:'todo',assignee:null,before_id:second.id});
      const column = (await call(board,'GET',{},a))[0];
      assert.deepEqual(column.groups.at(-1).tasks.map(t=>t.id),[first.id,second.id]);
      const simultaneous = await Promise.all(['review','in_progress'].map((status,i)=>
        call(route,'PATCH',{version:reordered.version,status},i?a:b)));
      const latest = simultaneous.find(row=>row.conflict);
      assert.equal(latest.version,reordered.version+2);
      assert.equal((await call(route,'GET',{},a)).status,latest.status);
      assert.deepEqual(leaks,[]);
      await call(route,'DELETE',{version:latest.version},a);
      await call(tasks+'/'+second.id,'DELETE',{version:second.version},a);
    });
    await t.test('personal chat, receipts, files and presence',async () => {
      const room = project.id;
      const inviteThird = await call(path+'invite','POST',{},a);
      const thirdJoined = next(outsider,'project:joined');
      await call('projects/join','POST',inviteThird,c);
      const third = (await thirdJoined).person;
      const toThird = path+'direct/'+third;
      const toMember = path+'direct/'+assignee;
      await call(toThird,'GET',{},c,404);
      await call(base+'direct/'+third,'GET',{},b,404);
      const privateEvents = [];
      const record = (event,data)=>privateEvents.push([event,data]);
      owner.onAny(record);
      const incoming = next(outsider,'chat:message');
      const notification = next(outsider,'alerts:changed');
      const one = await call(toThird,'POST',{content:'Личное сообщение'},b,201);
      assert.deepEqual(await incoming,one);
      assert.equal((await notification).project,room);
      const two = await call(toMember,'POST',{content:'Ответ'},c,201);
      const three = await call(toThird,'POST',{content:'Следующее'},b,201);
      const page = await call(toMember+'?limit=2','GET',{},c);
      assert.deepEqual(page.map(row=>row.id),[two.id,three.id]);
      const earlier = await call(toThird+'?before='+two.id+'&limit=2','GET',{},b);
      assert.deepEqual(earlier.map(row=>row.id),[one.id]);
      await call(toThird+'?limit=101','GET',{},b,400);
      assert.deepEqual(await call(toMember,'GET',{},a),[]);
      assert.deepEqual((await call(path+'chat','GET',{},a)).map(row=>row.id),[missed.id]);
      assert.ok((await call('alerts','GET',{},a)).every(row=>row.kind!=='direct'));
      assert.equal((await call('alerts','GET',{},c))[0].item,three.id);
      const counts = () => call(path+'chat/unread','GET',{},c);
      assert.equal((await counts()).find(row=>row.peer===assignee).unread,2);
      const status = next(member,'chat:read');
      await call(toMember+'/read','POST',{through:one.id},c);
      assert.equal((await status).person,third);
      assert.equal((await counts()).find(row=>row.peer===assignee).unread,1);
      await call(toMember+'/read','POST',{through:three.id},c);
      assert.equal((await call(toMember+'/read','POST',{through:one.id},c)).through,three.id);
      assert.ok((await counts()).every(row=>row.peer!==assignee));
      assert.ok((await call('alerts','GET',{},c)).filter(row=>row.kind==='direct').every(row=>row.seen));
      assert.deepEqual((await call(toThird,'GET',{},b))[0].read_by,[third]);
      await call(toMember+'/read','POST',{through:three.id},a,404);
      await call(toMember+'/'+one.id,'PUT',{version:1,content:'Подмена'},c,409);
      const edit = await call(toThird+'/'+one.id,'PUT',{version:1,content:'Правка'},b);
      await call(toThird+'/'+one.id,'DELETE',{version:edit.version},b);
      const sendFile = (route,cookie,name,data) => fetch(url+'/api/'+route+'/files',{
        method:'POST',headers:{cookie,'Content-Type':'application/octet-stream',
          'X-File-Name':encodeURIComponent(name)},body:data});
      const download = (route,cookie) => fetch(url+'/api/'+route,{headers:{cookie}});
      const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
      assert.equal((await sendFile(toThird,b,'../x.png',image)).status,400);
      const uploaded = await sendFile(toThird,b,'Рисунок.png',image);
      assert.equal(uploaded.status,201);
      const file = await uploaded.json();
      assert.equal(file.file_size,image.length);
      const suffix = '/'+file.id+'/file';
      assert.deepEqual(Buffer.from(await (await download(toMember+suffix,c)).arrayBuffer()),image);
      const preview = await download(toMember+suffix+'?preview=1',c);
      assert.equal(preview.headers.get('content-type'),'image/png');
      assert.equal(preview.headers.get('content-disposition'),'inline');
      assert.deepEqual(Buffer.from(await preview.arrayBuffer()),image);
      for (const route of [toMember+suffix+'?preview=1',toMember+suffix,path+'chat'+suffix,path+'files/'+file.id]) {
        assert.equal((await download(route,a)).status,404);
      }
      await call('favorites/team/'+file.id,'PUT',{favorite:true},a,404);
      await call(toThird+'/'+file.id,'DELETE',{version:file.version},b);
      assert.equal((await download(toMember+suffix,c)).status,404);
      const second = client(c,room);
      second.auth.peer = assignee;
      const synced = await connect(second);
      assert.deepEqual(synced.direct.map(row=>row.id),[two.id,three.id]);
      assert.deepEqual(synced.chat.map(row=>row.id),[missed.id]);
      assert.ok(synced.online.includes(third));
      outsider.disconnect();
      const online = async () => (await call(path+'members','GET',{},a)).find(row=>row.id===third).online;
      assert.equal(await online(),true);
      const offline = next(owner,'chat:presence');
      second.disconnect();
      assert.deepEqual(await offline,{project:room,person:third,online:false});
      assert.equal(await online(),false);
      owner.offAny(record);
      assert.ok(privateEvents.every(([event])=>event==='chat:presence'));
      const general = path+'chat';
      const sharedFile = await (await sendFile(general,b,'План.txt',bytes)).json();
      assert.deepEqual(Buffer.from(await (await download(general+'/'+sharedFile.id+'/file',a)).arrayBuffer()),bytes);
      assert.equal((await download(general+'/'+sharedFile.id+'/file?preview=1',a)).status,415);
      await call(general+'/read','POST',{through:sharedFile.id},a);
      assert.ok((await call(path+'chat/unread','GET',{},a)).every(row=>row.peer!==0));
    });
    const grading = path+'evaluations';
    const team = await call(path+'members','GET',{},a);
    const leader = team.find(row=>row.me).id;
    const peer = team.find(row=>row.id!==leader && row.id!==assignee).id;
    const deadline = new Date(Date.now()+60000).toISOString();
    const pair = {reviewer:assignee,target:leader};
    const config = {deadline,mode:'open',calculation:'weighted',assignments:[pair],
      criteria:[{name:'Код',scale:5,weight:40},{name:'Тесты',scale:10,weight:60}]};
    await t.test('evaluation permissions and criteria validation',async()=>{
      const solo = await call('projects','POST',{title:'Solo'},a,201);
      await call('projects/'+solo.id+'/evaluations','POST',{deadline},a,400);
      await call('projects/'+solo.id,'DELETE',{},a,204);
      await call(grading,'POST',{deadline},b,403);
      await call(base+'evaluations','GET',{},c,404);
      await call(path+'members/'+peer,'PATCH',{role:'observer'},a);
      await call(grading,'GET',{},c,403);
      await call(nodes,'POST',{kind:'text',x:1,y:2},c,403);
      await call(boardPath,'GET',{},c);
      for (const change of [{criteria:[]},{criteria:[{name:'A',weight:99}]},
        {criteria:[{name:'A',weight:100,scale:7}]},{assignments:[pair,pair]},
        {assignments:[{...pair,target:assignee}]},{assignments:[{...pair,reviewer:peer}]},
        {assignments:[{...pair,target:9999}]},{deadline:'2000-01-01T00:00:00Z'}]) {
        await call(grading,'POST',{...config,...change},a,400);
      }
      await call(path+'members/'+peer,'PATCH',{role:'member'},a);
    });
    await t.test('anonymous assignments, drafts, submission and private results',async()=>{
      const template = await call(grading+'/defaults','GET',{},b);
      assert.equal(template.criteria.length,5);
      const event = next(member,'evaluation:assigned');
      const round = await call(grading,'POST',{deadline},a,201);
      const route = grading+'/'+round.id;
      assert.deepEqual(await event,{project:project.id,evaluation:round.id});
      assert.equal((await call('alerts','GET',{},b))[0].evaluation,round.id);
      assert.equal(round.mode,'anonymous');
      assert.ok(round.criteria.every(item=>item.weight===20));
      await call(base+'evaluations/'+round.id,'GET',{},a,404);
      const draft = {status:'draft',scores:{1:3},comment:'secret'};
      const save = route+'/reviews/';
      await call(save+assignee,'PUT',draft,b,403);
      await call(save+leader,'PUT',draft,b);
      const mine = (await call(route,'GET',{},b)).assignments;
      assert.equal(mine.length,2);
      assert.equal(mine.find(x=>x.target===leader).comment,'secret');
      assert.ok(!JSON.stringify(await call(route,'GET',{},a)).includes('secret'));
      const submit = {status:'submitted',scores:{1:5,2:4,3:3,4:2,5:1},comment:'ok'};
      await call(save+assignee,'PUT',{...draft,status:'submitted'},a,400);
      await call(save+assignee,'PUT',{...submit,scores:{...submit.scores,2:6}},a,400);
      await call(save+assignee,'PUT',submit,a);
      await call(save+assignee,'PUT',draft,a,409);
      await call(save+assignee,'PUT',{...submit,scores:{1:5,2:5,3:5,4:5,5:5},comment:'good'},c);
      await call(route+'/results','GET',{},a,409);
      assert.deepEqual((await call(analytics,'GET',{},a)).rounds,[]);
      await call(route+'/close','POST',{},b,403);
      await call(route+'/close','POST',{},a);
      await call(save+leader,'PUT',submit,b,409);
      const report = await call(route+'/results','GET',{},a);
      assert.doesNotMatch(JSON.stringify(report),/reviewer|secret|"reviews"/);
      assert.equal(report.results.find(x=>x.target===leader).percent,null);
      const own = (await call(route+'/results','GET',{},b)).results;
      assert.equal(own.length,1);
      assert.equal(own[0].target,assignee);
      assert.equal(own[0].percent,80);
      assert.equal(own[0].averages[1].average,4.5);
      assert.equal(own[0].missed,0);
      assert.deepEqual(own[0].comments,['good','ok']);
    });
    await t.test('manual weighted reviews, reset confirmation and expiration',async()=>{
      await call(path+'members/'+peer,'PATCH',{role:'admin'},a);
      const round = await call(grading,'POST',config,c,201);
      const route = grading+'/'+round.id;
      const submit = {status:'submitted',scores:{1:5,2:5}};
      await call(route+'/reviews/'+leader,'PUT',submit,c,403);
      await call(route+'/reviews/'+leader,'PUT',submit,b);
      await call(route+'/results','GET',{},b,409);
      assert.equal((await call(route,'PUT',config,c,409)).code,'reset_required');
      const summary = await call(route+'/results','GET',{},c);
      assert.equal(summary.partial,true);
      assert.equal(summary.results[0].percent,70);
      assert.equal(summary.results[0].reviews[0].reviewer,assignee);
      const expires = Date.now()+800;
      const fresh = await call(route,'PUT',{...config,confirm_reset:true,deadline:new Date(expires).toISOString()},c,201);
      await call(route,'GET',{},a,404);
      const active = grading+'/'+fresh.id;
      assert.equal((await call(active,'GET',{},b)).assignments[0].status,'pending');
      await new Promise(resolve=>setTimeout(resolve,expires-Date.now()+80));
      await call(active+'/reviews/'+leader,'PUT',submit,b,409);
      assert.equal((await call(active,'GET',{},b)).assignments[0].status,'missed');
      assert.equal((await call(active+'/results','GET',{},a)).results[0].missed,1);
      await call(path+'members/'+peer,'PATCH',{role:'member'},a);
    });
    await t.test('analytics respects evaluation privacy and excludes private chat',async()=>{
      const report = await call(analytics,'GET',{},a);
      assert.equal(report.rounds.length,2);
      assert.equal(report.rounds[0].results.find(x=>x.target===assignee).percent,80);
      assert.ok(!report.activity.some(x=>x.kind==='direct'));
      assert.doesNotMatch(JSON.stringify(report.rounds),/reviewer|comment|secret/);
      const own = await call(analytics,'GET',{},b);
      assert.equal(own.rounds.length,1);
      assert.deepEqual(own.rounds[0].results.map(x=>x.target),[assignee]);
      await call(path+'members/'+peer,'PATCH',{role:'observer'},a);
      assert.deepEqual((await call(analytics,'GET',{},c)).rounds,[]);
      await call(path+'members/'+peer,'PATCH',{role:'member'},a);
    });
    await t.test('project roles, moderation, invitations and immediate removal',async () => {
      const room = 'projects/'+project.id;
      const people = await call(path+'members','GET',{},a);
      const ownerId = people.find(row=>row.me).id;
      const third = people.find(row=>row.id!==ownerId && row.id!==assignee).id;
      const role = (person,role,cookie=a,status=200) =>
        call(path+'members/'+person,'PATCH',{role},cookie,status);
      const observer = client(c,project.id);
      await connect(observer);
      await call(room,'PATCH',{title:'Нет'},b,403);
      await call(path+'leave','POST',{},a,409);
      await role(assignee,'admin');
      assert.equal((await call(room,'GET',{},b)).role,'admin');
      assert.equal((await call('projects/'+id,'GET',{},b)).role,'member');
      await call(room,'DELETE',{},b,403);
      await call(path+'transfer','POST',{person:third},b,403);
      await call(path+'members/'+ownerId,'DELETE',{},b,403);
      await role(third,'admin',b,403);
      await role(third,'admin');
      await role(third,'member',b,403);
      await call(path+'members/'+third,'DELETE',{},b,403);
      await role(third,'member');
      const renamed = next(member,'project:updated');
      await call(room,'PATCH',{title:'Новая команда'},b);
      assert.equal((await renamed).title,'Новая команда');
      const publicMsg = await call(path+'chat','POST',{content:'Модерация'},c,201);
      const privateMsg = await call(path+'direct/'+ownerId,'POST',{content:'Личное'},c,201);
      await call(path+'moderation/chat/'+privateMsg.id,'DELETE',{version:1},b,409);
      await call(path+'moderation/chat/'+publicMsg.id,'DELETE',{version:1},b);
      const task = await call(path+'tasks','POST',{title:'Сохранить',assignee:third},a,201);
      const demoted = await role(third,'observer',b);
      assert.equal(demoted.unassigned,1);
      const [unassigned] = await call(path+'tasks','GET',{},c);
      assert.equal(unassigned.assignee,null);
      assert.equal(unassigned.version,task.version+1);
      await call(path+'tasks','POST',{title:'Ошибка',assignee:third},a,400);
      for (const section of ['chat','direct/'+assignee,'documents','tasks','invite']) {
        await call(path+section,'POST',{title:'Тест',content:'Тест'},c,403);
      }
      const observerTask = path+'tasks/'+task.id;
      await call(observerTask+'/comments','POST',{content:'Запрещено'},c,403);
      await call(observerTask+'/rating','PUT',{stars:5},c,403);
      await call(observerTask,'PATCH',{version:unassigned.version,status:'done'},c,403);
      assert.equal((await call(observerTask+'/history','GET',{},c)).at(-1).details.assignee.from,third);
      await call(path+'tasks/'+task.id,'PUT',unassigned,c,403);
      await call(path+'tasks/'+task.id,'DELETE',unassigned,c,403);
      await call(path+'chat/read','POST',{through:missed.id},c);
      await call(path+'transfer','POST',{person:third},a,409);
      const projectFiles = url+'/api/'+path+'files';
      const send = cookie=>fetch(projectFiles,{method:'POST',headers:{cookie,
        'Content-Type':'application/octet-stream','X-File-Name':'info.txt'},body:bytes});
      assert.equal((await send(c)).status,403);
      const projectFile = await (await send(a)).json();
      const fileURL = projectFiles+'/'+projectFile.id;
      const view = await fetch(fileURL,{headers:{cookie:c}});
      assert.deepEqual(Buffer.from(await view.arrayBuffer()),bytes);
      await call(path+'files/'+projectFile.id,'DELETE',{version:1},c,403);
      const expiring = await call(path+'invite','POST',{},b);
      const leaving = next(observer,'project:left');
      await call(path+'leave','POST',{},c);
      assert.equal((await leaving).person,third);
      assert.equal((await fetch(fileURL,{headers:{cookie:c}})).status,404);
      await call('projects/join','POST',expiring,c,400);
      await call(path+'chat','GET',{},c,404);
      const cancelled = await call(path+'invite','POST',{},a);
      await call(path+'invite','DELETE',{},b,204);
      assert.equal(await call(path+'invite','GET',{},b),null);
      await call('projects/join','POST',cancelled,c,400);
      const old = await call(path+'invite','POST',{},a);
      const active = await call(path+'invite','POST',{role:'observer'},b);
      await call('projects/join','POST',old,c,400);
      assert.equal((await call('projects/join','POST',active,c)).role,'observer');
      await role(third,'member',b);
      const tab = client(c,project.id);
      await connect(tab);
      const removed = [next(observer,'project:left'),next(tab,'project:left')];
      const assigned = await call(path+'tasks','POST',{title:'Ещё задача',assignee:third},b,201);
      await call(path+'members/'+third,'DELETE',{},b);
      await Promise.all(removed);
      const detached = (await call(path+'tasks','GET',{},a)).find(row=>row.id===assigned.id);
      assert.equal(detached.assignee,null);
      await call(room,'GET',{},c,404);
      await call(path+'direct/'+third,'POST',{content:'Нет'},a,404);
      const received = [];
      for (const socket of [observer,tab]) socket.onAny(event=>received.push(event));
      const delivered = next(member,'chat:message');
      await call(path+'chat','POST',{content:'Для команды'},a,201);
      await delivered;
      const transferred = next(member,'project:transferred');
      const results = await Promise.all([1,2].map(()=>fetch(url+'/api/'+path+'transfer',{
        method:'POST',headers:{cookie:a,'Content-Type':'application/json'},body:JSON.stringify({person:assignee})
      })));
      assert.deepEqual(results.map(row=>row.status).sort(),[200,403]);
      assert.equal((await transferred).owner_id,assignee);
      assert.equal((await call(room,'GET',{},a)).role,'member');
      await call(room,'DELETE',{},a,403);
      const deleted = next(owner,'project:deleted');
      await call(room,'DELETE',{},b,204);
      assert.equal((await deleted).project,project.id);
      await call(room,'GET',{},b,404);
      assert.deepEqual(received,[]);
      assert.equal((await call('projects/'+id,'GET',{},a)).role,'owner');
    });
    const closed = next(member,'disconnect');
    await call('logout','POST',{},b,204);
    assert.equal(await closed,'io server disconnect');
    assert.match((await connect(member,'connect_error')).message,/Войдите/);
  });
  await call('logout','POST',{},a,204);
  await call('profile','GET',{},a,401);
  await call('login','POST',{...user,password:'wrong-pass'},'',401);
  await call('login','POST',user,'',204);
  await t.test('production boot, health, secure session and private files',async()=>{
    await stop();
    await start('production');
    assert.equal((await fetch(url+'/health')).status,200);
    for (const resource of ['/server.js','/.env','/whiteboard.js','/.git/config']) {
      assert.equal((await fetch(url+resource)).status,404);
    }
    const login = await fetch(url+'/api/login',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(user)});
    assert.equal(login.status,204);
    const cookie = login.headers.get('set-cookie');
    for (const flag of ['Secure','HttpOnly','SameSite=Lax']) assert.ok(cookie.includes(flag));
    assert.equal(login.headers.get('cache-control'),'no-store');
    const denied = await fetch(url+'/api/projects',{method:'POST',headers:{
      'Content-Type':'application/json',cookie:cookie.split(';')[0],'Sec-Fetch-Site':'cross-site'
    },body:JSON.stringify({title:'Invalid'})});
    assert.equal(denied.status,403);
  });
});
