import {listShared} from './teams.js';
import {chatHistory,unread} from './chat.js';
import {Server} from 'socket.io';
import {listAlerts} from './activity.js';

const projectRoom = id => 'project:'+id;
const userRoom = id => 'user:'+id;
const sessionRoom = digest => 'session:'+digest;

function allowRequest(req,callback) {
  const {origin,host} = req.headers;
  const scheme = process.env.NODE_ENV === 'production' || req.socket.encrypted ? 'https' : 'http';
  const allowed = req.headers['sec-fetch-site'] !== 'cross-site' &&
    (!origin || origin === scheme+'://'+host);
  callback(null,allowed);
}

export function realtime(server,query,sessionDigest,findSession) {
  const io = new Server(server,{allowRequest});

  // Don't deliver a stale snapshot when someone leaves during setup.
  const loading = new Map();
  function invalidate(project,person) {
    for (const [socket,removed] of loading) {
      if (person === undefined || socket.data.uid === person) removed.add(project);
    }
  }

  function online(uid) {
    return io.of('/').adapter.rooms.has(userRoom(uid));
  }

  function presence(socket,uid,connected) {
    for (const room of socket.rooms) {
      if (!room.startsWith('project:')) continue;
      const project = Number(room.slice('project:'.length));
      socket.to(room).emit('chat:presence',{project,person:uid,online:connected});
    }
  }

  io.use(async (socket,next) => {
    try {
      const digest = sessionDigest(socket.request.headers.cookie);
      const session = await findSession(digest);
      if (!session) return next(new Error('Войдите в аккаунт'));
      socket.data = {digest,uid:session.account_id,expires:session.expires};
      next();
    } catch {
      next(new Error('Ошибка проверки сессии'));
    }
  });

  io.on('connection',async socket => {
    const {digest,uid,expires} = socket.data;
    const timeout = setTimeout(()=>socket.disconnect(true),new Date(expires).getTime()-Date.now());
    socket.once('disconnect',()=>clearTimeout(timeout));
    socket.join(sessionRoom(digest));
    try {
      // A logout may have happened between the handshake and joining the session room.
      if (!await findSession(digest) || !socket.connected) return socket.disconnect(true);
      const firstConnection = !online(uid);
      socket.join(userRoom(uid));
      socket.once('disconnecting',()=>{
        if (io.of('/').adapter.rooms.get(userRoom(uid))?.size === 1) presence(socket,uid,false);
      });
      const removed = new Set();
      loading.set(socket,removed);
      const rows = await query('SELECT project FROM members WHERE person=$1',[uid]);
      if (!socket.connected) return;
      const projects = rows.map(row=>row.project).filter(id=>!removed.has(id));
      socket.join(projects.map(projectRoom));
      if (firstConnection) presence(socket,uid,true);
      const active = socket.handshake.auth?.project;
      const snapshot = {projects,alerts:await listAlerts(query,uid)};
      if (projects.includes(active)) {
        snapshot.project = active;
        snapshot.chat = await chatHistory(query,active,uid);
        snapshot.unread = await unread(query,active,uid);
        const members = await query('SELECT person FROM members WHERE project=$1',[active]);
        snapshot.online = members.map(row=>row.person).filter(online);
        const peer = socket.handshake.auth?.peer;
        if (peer !== uid && members.some(row=>row.person===peer)) {
          snapshot.peer = peer;
          snapshot.direct = await chatHistory(query,active,uid,peer);
        }
        snapshot.tasks = await listShared(query,active,'tasks',uid);
      }
      if (projects.some(id=>removed.has(id))) return socket.conn.close();
      socket.emit('sync:ready',snapshot);
    } catch {
      socket.conn.close();
    } finally {
      loading.delete(socket);
    }
  });

  return {
    close:()=>io.close(),
    online,
    board(project,collection,action,row) {
      io.to(projectRoom(project)).emit('whiteboard:changed',{project,collection,action,row});
    },
    evaluation(project,recipients,evaluation) {
      for (const uid of recipients) {
        io.to(userRoom(uid)).emit('evaluation:assigned',{project,evaluation});
        io.to(userRoom(uid)).emit('alerts:changed',{project});
      }
    },
    chat(project,uid,peer,action,row) {
      const room = peer ? io.to([userRoom(uid),userRoom(peer)]) : io.to(projectRoom(project));
      const data = {...row,project};
      if (peer) Object.assign(data,{author:uid,recipient:peer});
      room.emit('chat:'+action,data);
      if (action === 'message') {
        room.except(userRoom(uid)).emit('alerts:changed',{project});
      } else if (action === 'deleted') {
        room.emit('alerts:changed',{project});
      } else if (action === 'read') {
        io.to(userRoom(uid)).emit('alerts:changed',{project});
      }
    },
    revoke(digest) {
      io.in(sessionRoom(digest)).disconnectSockets(true);
    },
    joined(uid,project) {
      io.in(userRoom(uid)).socketsJoin(projectRoom(project));
      io.to(projectRoom(project)).emit('project:joined',{project,person:uid});
    },
    project(project,action,details) {
      io.to(projectRoom(project)).emit('project:'+action,{project,...details});
    },
    left(project,person) {
      invalidate(project,person);
      io.in(userRoom(person)).socketsLeave(projectRoom(project));
      io.to([userRoom(person),projectRoom(project)]).emit('project:left',{project,person});
    },
    deleted(project) {
      invalidate(project);
      io.to(projectRoom(project)).emit('project:deleted',{project});
      io.in(projectRoom(project)).socketsLeave(projectRoom(project));
    },
    taskActivity(project,action,row,recipients=[]) {
      io.to(projectRoom(project)).emit('task:'+action,{project,...row});
      for (const person of recipients) io.to(userRoom(person)).emit('alerts:changed',{project});
    },
    changed(project,section,action,row,author) {
      const event = section === 'tasks' ? 'task' : section;
      const name = event+':'+action;
      io.to(projectRoom(project)).emit(name,{...row,project});
      // Match the database trigger. Each recipient reloads only their own alerts.
      if (action === 'created') {
        io.to(projectRoom(project)).except(userRoom(author)).emit('alerts:changed',{project});
      } else if (action === 'deleted') {
        io.to(projectRoom(project)).emit('alerts:changed',{project});
      } else if (section==='tasks') {
        const members = io.of('/').adapter.rooms.get(projectRoom(project));
        for (const person of new Set([row.author,row.assignee])) {
          if (!person || person===author) continue;
          for (const id of io.of('/').adapter.rooms.get(userRoom(person)) ?? []) {
            if (members?.has(id)) io.to(id).emit('alerts:changed',{project});
          }
        }
      }
    },
    read(uid,through) {
      io.to(userRoom(uid)).emit('alerts:read',{through});
    }
  };
}
