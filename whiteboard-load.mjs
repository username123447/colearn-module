import {io} from 'socket.io-client';
import {resolve,join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
const cwd = resolve('.');
const dir = await mkdtemp(join(tmpdir(),'syncly-load-'));
const server = spawn(process.execPath,['server.js'],{cwd,env:{...process.env,PORT:'0',BIND_ADDRESS:'127.0.0.1',NODE_ENV:'test',DATA_DIR:dir,DATABASE_URL:''},stdio:['ignore','pipe','inherit']});
const users = [], sockets = [], events = new Map(), delays = [], http = [];
let failures=0, disconnects=0, duplicates=0, unexpected=0, missing=0;
function stats(values){
  const sorted = [...values].sort((a,b)=>a-b);
  const at = p=>Number(sorted[Math.ceil(sorted.length*p)-1]?.toFixed(2));
  return {count:sorted.length,p50:at(.5),p95:at(.95),p99:at(.99),max:at(1),over1000:sorted.filter(x=>x>1000).length,over2000:sorted.filter(x=>x>2000).length};
}
try {
  const [line]=await once(server.stdout,'data',{signal:AbortSignal.timeout(20000)});
  const url=line.toString().trim();
  async function api(index,path,body,method='POST'){
    const res=await fetch(url+'/api/'+path,{method,signal:AbortSignal.timeout(10000),headers:{cookie:users[index]||'','Content-Type':'application/json'},body:body && JSON.stringify(body)});
    if(!res.ok) throw Error(path+' '+res.status+' '+await res.text());
    if(res.status===204) return res.headers.get('set-cookie').split(';')[0];
    return res.json();
  }
  for(let i=0;i<30;i++) users.push(await api(i,'register',{email:'check'+i+'@example.org',password:randomUUID(),name:'Check '+i}));
  const {id}=await api(0,'projects',{title:'TC-32'});
  const path='projects/'+id+'/';
  for(let i=1;i<30;i++) await api(i,'projects/join',await api(0,path+'invite',{}));
  await Promise.all(users.map(async(cookie,i)=>{
    const socket=io(url,{extraHeaders:{Cookie:cookie,Origin:url},forceNew:true,transports:['websocket'],auth:{project:id},autoConnect:false});
    sockets.push(socket);
    socket.on('disconnect',()=>disconnects++);
    socket.on('whiteboard:changed',({project,action,row})=>{
      const entry=events.get(row.data.text);
      if(!entry || project!==id || action!==entry.event){unexpected++;return}
      if(entry.seen.has(i)){duplicates++;return}
      entry.seen.add(i);
      delays.push(performance.now()-entry.start);
    });
    const ready=once(socket,'sync:ready',{signal:AbortSignal.timeout(15000)});
    socket.connect();
    const [snapshot]=await ready;
    if(snapshot.project!==id) throw Error('project missing');
  }));
  const current=[], start=performance.now();
  console.log('READY',new Date().toISOString(),sockets.length);
  // Each client edits its own node once per second. Every socket must see every write.
  for(let n=0;n<30;n++){
    await wait(Math.max(0,start+n*1000-performance.now()));
    await Promise.all(users.map(async(_,i)=>{
      const create=n===0;
      const title='Round '+n+' user '+i;
      const data=create ? {kind:'sticky',x:i,y:0,text:title} : {text:title,y:n,version:current[i].version};
      const entry={start:performance.now(),seen:new Set(),event:create?'created':'updated'};
      events.set(title,entry);
      try{
        const result=await api(i,path+'whiteboard/nodes'+(create?'':'/'+current[i].id),data,create?'POST':'PATCH');
        http.push(performance.now()-entry.start);
        if(result.data.text!==title || result.data.y!==n) throw Error('Wrong response');
        current[i]=result;
      }catch(err){if(++failures<4) console.error(err.message)}
    }));
    if(n%12===0) console.log(n,stats(delays),{failures,disconnects,duplicates,unexpected});
  }
  await wait(Math.max(0,start+30000-performance.now()));
  const duration=(performance.now()-start)/1000;
  for(const entry of events.values())missing+=30-entry.seen.size;
  const rows=(await api(0,path+'whiteboard',undefined,'GET')).nodes;
  const summary={duration,clients:sockets.length,connected:sockets.filter(x=>x.connected).length,operations:events.size,expected:events.size*30,deliveries:stats(delays),http:stats(http),missing,duplicates,unexpected,disconnects,failures,rows:rows.length,matched:current.filter(x=>rows.some(y=>y.id===x.id && y.version===x.version && y.data.text===x.data.text)).length};
  console.log(JSON.stringify(summary));
  if(missing || duplicates || unexpected || disconnects || failures || summary.matched!==30 || summary.connected!==30 || summary.deliveries.over2000) process.exitCode=1;
}finally{
  for(const socket of sockets) socket.disconnect();
  if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited}
  await rm(dir,{recursive:true,force:true,maxRetries:3});
}
