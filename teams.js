import {files} from './activity.js';
import express from 'express';
import {randomBytes, createHash} from 'node:crypto';

export async function teams(query) {
  const router = express.Router();
  for (const sql of [
    'CREATE TABLE IF NOT EXISTS projects(id serial PRIMARY KEY, title text NOT NULL, owner_id int NOT NULL REFERENCES accounts)',
    'CREATE TABLE IF NOT EXISTS members(project int REFERENCES projects ON DELETE CASCADE, person int REFERENCES accounts, PRIMARY KEY(project,person))',
    'CREATE TABLE IF NOT EXISTS invites(project int PRIMARY KEY REFERENCES projects ON DELETE CASCADE, digest text UNIQUE NOT NULL, expiry timestamptz NOT NULL)',
    `CREATE TABLE IF NOT EXISTS shared_items(
      id serial PRIMARY KEY, project int NOT NULL REFERENCES projects ON DELETE CASCADE,
      author int NOT NULL REFERENCES accounts, kind text NOT NULL, title text NOT NULL,
      content text NOT NULL, assignee int REFERENCES accounts, done boolean DEFAULT false,
      version int DEFAULT 1, created timestamptz DEFAULT now())`
  ]) await query(sql);

  const digest = code => createHash('sha256').update(code).digest('hex');
  const clean = value => typeof value === 'string' ? value.trim() : '';
  const invalid = res => res.status(400).json({error:'Проверьте введённые данные'});
  const missing = res => res.status(404).json({error:'Проект или запись недоступны'});
  const conflict = res => res.status(409).json({error:'Запись уже изменилась. Скопируйте свой текст и обновите страницу.'});
  router.use(express.json({limit:'256kb'}));
  router.get('/',async(req,res) => {
    res.json(await query(`SELECT id,title,owner_id=$1 AS owner FROM projects
      JOIN members ON project=id WHERE person=$1 ORDER BY id DESC`,[req.uid]));
  });
  router.post('/',async(req,res) => {
    const title = clean(req.body?.title);
    if (!title || title.length>100) return invalid(res);
    const [row] = await query(`WITH added AS (
      INSERT INTO projects(title,owner_id) VALUES($1,$2) RETURNING id
    ) INSERT INTO members SELECT id,$2 FROM added RETURNING project AS id`,[title,req.uid]);
    res.status(201).json(row);
  });
  router.post('/join',async(req,res) => {
    const code = clean(req.body?.code);
    const [row] = await query(`WITH claimed AS (
      DELETE FROM invites i WHERE digest=$1 AND expiry>now()
      AND NOT EXISTS (SELECT 1 FROM members WHERE project=i.project AND person=$2)
      RETURNING project
    ) INSERT INTO members SELECT project,$2 FROM claimed RETURNING project AS id`,[digest(code),req.uid]);
    if (!row) return res.status(400).json({error:'Код недействителен или вы уже в проекте'});
    res.json(row);
  });
  router.use('/:project',async(req,res,next) => {
    const id = req.params.project;
    if (!/^[1-9]\d{0,8}$/.test(id)) return missing(res);
    const [access] = await query(`SELECT owner_id=$2 AS owner FROM projects
      JOIN members ON project=id WHERE id=$1 AND person=$2`,[id,req.uid]);
    if (!access) return missing(res);
    req.project = Number(id);
    req.owner = access.owner;
    next();
  });
  router.post('/:project/invite',async(req,res) => {
    if (!req.owner) return res.status(403).json({error:'Код выдаёт владелец проекта'});
    const code = randomBytes(18).toString('base64url');
    await query(`INSERT INTO invites VALUES($1,$2,now()+interval '24 hours')
      ON CONFLICT(project) DO UPDATE SET digest=excluded.digest,expiry=excluded.expiry`,[req.project,digest(code)]);
    res.json({code});
  });
  router.get('/:project/members',async(req,res) => {
    res.json(await query(`SELECT id,name,id=$2 AS me FROM accounts JOIN members ON person=id
      WHERE project=$1 ORDER BY id`,[req.project,req.uid]));
  });
  files(router,query,missing);
  router.use('/:project/:section',(req,res,next) => {
    if (!['chat','documents','tasks','files'].includes(req.params.section)) return missing(res);
    next();
  });
  router.get('/:project/:section',async(req,res) => {
    const section = req.params.section;
    const sql = `SELECT s.*,a.name,EXISTS(SELECT 1 FROM stars WHERE item=s.id AND person=$3) AS favorite FROM shared_items s JOIN accounts a ON a.id=s.author
      WHERE project=$1 AND kind=$2 ORDER BY s.id DESC`;
    const rows = await query(sql+(section==='chat'?' LIMIT 100':''),[req.project,section,req.uid]);
    res.json(section==='chat'?rows.reverse():rows);
  });
  router.all('/:project/:section{/:item}',async(req,res) => {
    const {section,item} = req.params;
    if (section==='files' && req.method!=='DELETE') return missing(res);
    const create = req.method==='POST';
    if (item && !/^[1-9]\d{0,8}$/.test(item)) return missing(res);
    if (create === Boolean(item) || !['POST','PUT','DELETE'].includes(req.method)
        || (section==='chat' && !create)) return missing(res);
    const {version,done=false,assignee=null} = req.body || {};
    const title = section==='chat'?'':clean(req.body?.title);
    const content = clean(req.body?.content);
    const key = [req.project,section,item,version];
    if (!create && !Number.isSafeInteger(version)) return invalid(res);
    if (req.method==='DELETE') {
      const [row] = await query(`DELETE FROM shared_items WHERE project=$1 AND kind=$2 AND id=$3
        AND version=$4 AND (author=$5 OR $6) RETURNING id`,[...key,req.uid,req.owner]);
      if (!row) return res.status(409).json({error:'Запись изменилась или нет прав на удаление'});
      return res.json(row);
    }
    if (title.length>150 || (section!=='chat' && !title) || (section==='chat' && !content)
        || content.length>(section==='documents'?40000:4000) || typeof done!=='boolean') return invalid(res);
    if (assignee!==null && (section!=='tasks' || !Number.isSafeInteger(assignee) ||
      !(await query('SELECT 1 FROM members WHERE project=$1 AND person=$2',[req.project,assignee])).length)) return invalid(res);
    const fields = [title,content,assignee,section==='tasks' && done];
    if (create) {
      const [row] = await query(`INSERT INTO shared_items(project,kind,author,title,content,assignee,done)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[req.project,section,req.uid,...fields]);
      return res.status(201).json(row);
    }
    const [row] = await query(`UPDATE shared_items SET title=$5,content=$6,assignee=$7,done=$8,version=version+1
      WHERE project=$1 AND kind=$2 AND id=$3 AND version=$4 RETURNING *`,[...key,...fields]);
    if (!row) return conflict(res);
    res.json(row);
  });
  router.use((req,res)=>missing(res));
  return router;
}
