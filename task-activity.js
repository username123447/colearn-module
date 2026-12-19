import {fileUpload} from './activity.js';

const fileFields = 'id,task,author,name,octet_length(data) AS size,created';

export function taskActivity(routes,query,events) {
  function comments(id) {
    return query(`SELECT c.*,a.name FROM team_task_comments c JOIN accounts a ON a.id=c.author
      WHERE task=$1 ORDER BY c.id`,[id]);
  }
  function files(id) {
    return query(`SELECT ${fileFields} FROM team_task_files WHERE task=$1 ORDER BY id`,[id]);
  }
  async function rating(task,uid) {
    const [result] = await query(`SELECT count(*)::int AS count,avg(stars)::float8 AS average,
      max(stars) FILTER (WHERE person=$2) AS mine FROM team_task_ratings WHERE task=$1`,[task,uid]);
    return result;
  }

  routes.get('/:id',async(req,res)=>{
    const task = req.task;
    const [messages,attachments,stars] = await Promise.all([
      comments(task.id),files(task.id),rating(task.id,req.uid)
    ]);
    res.json({...task,comments:messages,files:attachments,rating:stars});
  });
  routes.get('/:id/history',async(req,res)=>{
    res.json(await query(`SELECT h.*,a.name FROM team_task_history h JOIN accounts a ON a.id=h.actor
      WHERE task=$1 ORDER BY h.id`,[req.task.id]));
  });
  routes.get('/:id/comments',async(req,res)=>res.json(await comments(req.task.id)));
  routes.post('/:id/comments',async(req,res)=>{
    const content = req.body?.content;
    if (typeof content!=='string' || !content.trim() || content.length>4000 || content.includes('\0')) {
      return res.status(400).json({error:'Введите комментарий до 4000 символов'});
    }
    const [row] = await query(`WITH added AS (
      INSERT INTO team_task_comments(task,author,content) VALUES($1,$2,$3) RETURNING *
    ), notified AS (
      INSERT INTO alerts(person,item,event,actor)
      SELECT m.person,s.id,'comment',$2 FROM shared_items s JOIN members m ON m.project=s.project
      WHERE s.id=$1 AND m.person IN (s.author,s.assignee) RETURNING person
    ) SELECT added.*,ARRAY(SELECT person FROM notified) AS recipients FROM added`,
      [req.task.id,req.uid,content.trim()]);
    const {recipients,...comment} = row;
    events.taskActivity(req.project,'comment',comment,recipients);
    res.status(201).json(comment);
  });

  routes.get('/:id/files',async(req,res)=>res.json(await files(req.task.id)));
  routes.post('/:id/files',...fileUpload,async(req,res)=>{
    const [file] = await query(`WITH added AS (
      INSERT INTO team_task_files(task,author,name,data) VALUES($1,$2,$3,$4) RETURNING ${fileFields}
    ), logged AS (
      INSERT INTO team_task_history(task,actor,action,details)
      SELECT task,author,'file_added',jsonb_build_object('id',id,'name',name) FROM added
    ) SELECT * FROM added`,[req.task.id,req.uid,req.uploadTitle,req.body]);
    events.taskActivity(req.project,'file_added',file);
    res.status(201).json(file);
  });
  routes.param('file',(req,res,next,id)=>{
    if (!/^[1-9]\d{0,8}$/.test(id)) return res.status(404).json({error:'Файл недоступен'});
    next();
  });
  routes.get('/:id/files/:file',async(req,res)=>{
    const [file] = await query('SELECT name,data FROM team_task_files WHERE task=$1 AND id=$2',
      [req.task.id,req.params.file]);
    if (!file) return res.status(404).json({error:'Файл недоступен'});
    res.attachment(file.name).type('application/octet-stream').send(Buffer.from(file.data));
  });
  routes.delete('/:id/files/:file',async(req,res)=>{
    const [file] = await query(`WITH removed AS (
      DELETE FROM team_task_files WHERE task=$1 AND id=$2 AND (author=$3 OR $4) RETURNING id,task,name
    ), logged AS (
      INSERT INTO team_task_history(task,actor,action,details)
      SELECT task,$3,'file_deleted',jsonb_build_object('id',id,'name',name) FROM removed
    ) SELECT * FROM removed`,[req.task.id,req.params.file,req.uid,req.manager]);
    if (!file) return res.status(404).json({error:'Файл недоступен'});
    events.taskActivity(req.project,'file_deleted',file);
    res.json(file);
  });

  routes.put('/:id/rating',async(req,res)=>{
    const {id,status,assignee} = req.task;
    if (!['review','done'].includes(status)) return res.status(409).json({error:'Задача ещё не на ревью'});
    if (assignee===req.uid) return res.status(403).json({error:'Нельзя оценивать свою работу'});
    const stars = req.body?.stars;
    if (!Number.isInteger(stars) || stars<1 || stars>5) return res.status(400).json({error:'Выберите от 1 до 5 звёзд'});
    await query(`INSERT INTO team_task_ratings(task,person,stars) VALUES($1,$2,$3)
      ON CONFLICT(task,person) DO UPDATE SET stars=excluded.stars`,[id,req.uid,stars]);
    const result = await rating(id,req.uid);
    events.taskActivity(req.project,'rating',{task:id,count:result.count,average:result.average});
    res.json(result);
  });
}
