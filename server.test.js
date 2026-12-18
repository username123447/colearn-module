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
  async function start() {
    child = spawn(process.execPath,['server.js'],{
      env:{...process.env,DATABASE_URL:'',DATA_DIR:dir,PORT:'0',NODE_ENV:'test'},
      stdio:['ignore','pipe','inherit']
    });
    url = (await once(child.stdout,'data'))[0].toString().trim();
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
  await call(base+'chat','POST',{content:'Привет'},b,201);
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
  assert.deepEqual(await call('profile','GET',{},a),profile);
  assert.equal((await call('tasks','GET',{},a))[0].done,true);
  const [note] = await call('notes','GET',{},a);
  assert.equal(note.content,'saved');
  await call('favorites/personal/'+note.id,'PUT',{favorite:true},b,404);
  await call('favorites/personal/'+note.id,'PUT',{favorite:true},a);
  assert.equal((await call('favorites','GET',{},a))[0].title,'saved');
  await call('notes/'+note.id,'DELETE',{},a);
  await call('logout','POST',{},a,204);
  await call('profile','GET',{},a,401);
  await call('login','POST',{...user,password:'wrong-pass'},'',401);
  await call('login','POST',user,'',204);
});
