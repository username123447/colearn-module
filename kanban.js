import express from 'express';
import {validDate} from './tasks.js';
import {migrateKanban} from './kanban-schema.js';
import {taskActivity} from './task-activity.js';

const columns = [
  {status:'todo',title:'Сделать'},
  {status:'in_progress',title:'В работе'},
  {status:'review',title:'На ревью'},
  {status:'done',title:'Готово'}
];
const validId = n => Number.isInteger(n) && n > 0 && n <= 2147483647;
const missing = res => res.status(404).json({error:'Задача недоступна'});
const invalid = (res,error='Проверьте поля задачи') => res.status(400).json({error});
const text = (value,max) => typeof value === 'string' && !value.includes('\0') && value.length<=max;
const taskWhere = "project=$1 AND kind='tasks' AND id=$2";

function board(tasks,people,uid) {
  const members = people.filter(m=>m.role!=='observer').sort((a,b)=>Number(b.id===uid)-Number(a.id===uid));
  members.push({id:null,name:'Без исполнителя'});
  tasks.sort((a,b)=>a.position-b.position || a.id-b.id);
  return columns.map(column=>{
    const cards = tasks.filter(task=>task.status===column.status);
    const groups = new Map(members.map(({id,name})=>[id,{assignee:id,name,tasks:[]}]));
    for (const card of cards) {
      if (!groups.has(card.assignee)) groups.set(card.assignee,{assignee:card.assignee,name:null,tasks:[]});
      groups.get(card.assignee).tasks.push(card);
    }
    return {...column,total:cards.length,mine:cards.filter(t=>t.assignee===uid).length,groups:[...groups.values()]};
  });
}

function readTask(body,old) {
  const {
    title=old?.title, content=old?.content ?? '', assignee=old?.assignee ?? null,
    priority=old?.priority ?? 'normal', start_date=old?.start_date ?? null,
    due_date=old?.due_date ?? null, done, before_id
  } = body;
  let status = body.status ?? old?.status ?? 'todo';
  if (!text(title,150) || !title.trim() || !text(content,4000)) return null;
  if (assignee!==null && !validId(assignee)) return null;
  if (before_id!=null && (!validId(before_id) || before_id===old?.id)) return null;
  if (!['low','normal','high'].includes(priority) || body.status===null ||
      !columns.some(column=>column.status===status)) return null;
  if (!validDate(start_date) || !validDate(due_date) || (start_date && due_date && start_date>due_date)) return null;
  if (done!==undefined && typeof done!=='boolean') return null;
  // A legacy form posts done on every edit, including cards in intermediate states.
  if (done!==undefined && done!==old?.done && (body.status===undefined || body.status===old?.status)) {
    status = done ? 'done' : 'todo';
  }
  if (!old && assignee===null) status='todo';
  return {title:title.trim(),content:content.trim(),assignee,priority,start_date,due_date,status};
}

export function assignedTasks(query) {
  return async (req,res)=>{
    const rows = await query(`SELECT s.*,p.title AS project_name FROM shared_items s
      JOIN projects p ON p.id=s.project JOIN members m ON m.project=p.id AND m.person=$1
      WHERE s.kind='tasks' AND s.assignee=$1 ORDER BY s.done,s.due_date NULLS LAST,s.id DESC`,[req.uid]);
    res.json(rows);
  };
}

export async function registerKanban(router,query,events,listShared) {
  await migrateKanban(query);
  const routes = express.Router();
  router.get('/:project/kanban',async(req,res)=>{
    const tasks = await listShared(query,req.project,'tasks',req.uid);
    const people = await query(`SELECT a.id,a.name,m.role FROM members m JOIN accounts a ON a.id=m.person
      WHERE m.project=$1 ORDER BY a.id`,[req.project]);
    res.json(board(tasks,people,req.uid));
  });
  routes.get('/',async(req,res)=>{
    const tasks = await listShared(query,req.project,'tasks',req.uid);
    res.json(req.query.mine==='true' ? tasks.filter(t=>t.assignee===req.uid) : tasks);
  });
  routes.param('id',async(req,res,next,id)=>{
    if (!/^[1-9]\d{0,8}$/.test(id)) return missing(res);
    const [task] = await query(`SELECT * FROM shared_items WHERE ${taskWhere}`,[req.project,id]);
    if (!task) return missing(res);
    req.task = task;
    next();
  });

  async function save(req,res) {
    const old = req.task;
    const body = req.body ?? {};
    if (old && (!validId(body.version) || body.version>old.version)) return invalid(res,'Проверьте версию задачи');
    const editable = ['title','content','assignee','priority','start_date','due_date','status','done','before_id'];
    if (old && !editable.some(field=>Object.hasOwn(body,field))) return invalid(res);
    const card = readTask(body,old);
    if (!card) return invalid(res);
    const {title,content,assignee,priority,start_date,due_date,status} = card;
    const {before_id,request_id} = body;
    if (!old && request_id!==undefined) {
      if (typeof request_id!=='string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(request_id)) return invalid(res);
      const [saved] = await query(`SELECT * FROM shared_items
        WHERE project=$1 AND author=$2 AND kind='tasks' AND request_id=$3`,[req.project,req.uid,request_id]);
      if (saved) return res.json(saved);
    }
    if (due_date && due_date!==old?.due_date && due_date<new Date().toISOString().slice(0,10)
        && body.confirm_past!==true) {
      return res.status(409).json({code:'past_deadline',error:'Срок уже прошёл. Подтвердите дату или измените её'});
    }
    if (assignee!==null) {
      const [person] = await query("SELECT 1 FROM members WHERE project=$1 AND person=$2 AND role<>'observer'",
        [req.project,assignee]);
      if (!person) return invalid(res,'Выберите исполнителя из команды');
    }

    // One project-wide order allows filtering by status or by assignee without losing order.
    let position = old?.position;
    if (before_id!=null) {
      const [anchor] = await query(`SELECT position,status FROM shared_items WHERE ${taskWhere}`,[req.project,before_id]);
      if (!anchor || anchor.status!==status) return invalid(res,'Карточка назначения отсутствует в колонке');
      position = anchor.position;
    } else if (!old || before_id===null || status!==old.status) {
      const [tail] = await query("SELECT coalesce(max(position),0)+1 AS next FROM shared_items WHERE project=$1 AND kind='tasks'",[req.project]);
      position = tail.next;
    }
    const args = [req.project,req.uid,title,content,assignee,priority,start_date,due_date,status,position];
    const shift = before_id!=null ? `WITH shifted AS (
      UPDATE shared_items SET position=position+1 WHERE project=$1 AND kind='tasks'
      AND position>=$10 ${old ? 'AND id<>$11' : ''}
    ) ` : '';
    let rows;
    if (!old) {
      rows = await query(shift+`INSERT INTO shared_items(project,author,kind,title,content,assignee,priority,
        start_date,due_date,status,position,done,completed_at,request_id)
        VALUES($1,$2,'tasks',$3,$4,$5,$6,$7,$8,$9,$10,$9='done',CASE WHEN $9='done' THEN now() END,$11)
        RETURNING *`,[...args,request_id]);
    } else {
      rows = await query(shift+`UPDATE shared_items SET last_editor=$2,title=$3,content=$4,assignee=$5,
        priority=$6,start_date=$7,due_date=$8,status=$9,position=$10,done=($9='done'),
        completed_at=CASE WHEN $9<>'done' THEN NULL WHEN done THEN completed_at ELSE now() END,
        version=version+1 WHERE project=$1 AND kind='tasks' AND id=$11 RETURNING *`,[...args,old.id]);
    }
    const [saved] = rows;
    if (before_id!=null) saved.before_id = before_id;
    if (old && body.version<old.version) {
      saved.conflict = {previous_version:old.version,message:'Задача уже менялась. Последние правки сохранены'};
    }
    events.changed(req.project,'tasks',old?'updated':'created',saved,req.uid);
    res.status(old?200:201).json(saved);
  }

  routes.post('/',save);
  routes.put('/:id',save);
  routes.patch('/:id',save);
  routes.delete('/:id',async(req,res)=>{
    if (!req.manager && req.task.author!==req.uid) return res.status(403).json({error:'Нет прав на удаление'});
    if (req.body?.version!==req.task.version) return res.status(409).json({error:'Обновите карточку перед удалением'});
    const [row] = await query(`DELETE FROM shared_items WHERE ${taskWhere} RETURNING id`,[req.project,req.task.id]);
    events.changed(req.project,'tasks','deleted',row,req.uid);
    res.json(row);
  });
  taskActivity(routes,query,events);
  routes.use((req,res)=>missing(res));
  router.use('/:project/tasks',routes);
}
