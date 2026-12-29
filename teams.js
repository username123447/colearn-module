import {registerAnalytics} from './analytics.js';
import {registerWhiteboard} from './whiteboard.js';
import {registerEvaluations} from './evaluations.js';
import {registerKanban} from './kanban.js';
import {registerChat} from './chat.js';
import {files} from './activity.js';
import express from 'express';
import {registerProjects} from './projects.js';

export async function listShared(query,project,section,uid) {
  const sql = `SELECT s.*,a.name,EXISTS(SELECT 1 FROM stars WHERE item=s.id AND person=$3) AS favorite FROM shared_items s JOIN accounts a ON a.id=s.author
    WHERE project=$1 AND kind=$2 ORDER BY s.id DESC`;
  return query(sql,[project,section,uid]);
}

export async function teams(query,events) {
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

  await query('CREATE INDEX IF NOT EXISTS project_items ON shared_items(project,kind,id)');
  await query('CREATE INDEX IF NOT EXISTS person_projects ON members(person,project)');
  const clean = value => typeof value === 'string' ? value.trim() : '';
  const invalid = res => res.status(400).json({error:'Проверьте введённые данные'});
  const missing = res => res.status(404).json({error:'Проект или запись недоступны'});
  const conflict = res => res.status(409).json({error:'Запись уже изменилась. Скопируйте свой текст и обновите страницу.'});
  router.use(express.json({limit:'256kb'}));
  // Read binary request bodies before entering the per-project write queue.
  router.use(express.raw({type:'application/octet-stream',limit:'10mb'}));
  await registerProjects(router,query,events);
  await registerEvaluations(router,query,events);
  await registerKanban(router,query,events,listShared);
  await registerChat(router,query,events);
  await registerWhiteboard(router,query,events);
  registerAnalytics(router,query);
  files(router,query,missing,events);
  router.use('/:project/:section',(req,res,next) => {
    if (!['documents','files'].includes(req.params.section)) return missing(res);
    next();
  });
  router.get('/:project/:section',async(req,res) => {
    const section = req.params.section;
    res.json(await listShared(query,req.project,section,req.uid));
  });
  router.all('/:project/:section{/:item}',async(req,res) => {
    const {section,item} = req.params;
    if (section==='files' && req.method!=='DELETE') return missing(res);
    const create = req.method==='POST';
    if (item && !/^[1-9]\d{0,8}$/.test(item)) return missing(res);
    if (create === Boolean(item) || !['POST','PUT','DELETE'].includes(req.method)) return missing(res);
    const {version} = req.body || {};
    const title = clean(req.body?.title);
    const content = clean(req.body?.content);
    const key = [req.project,section,item,version];
    if (!create && !Number.isSafeInteger(version)) return invalid(res);
    if (req.method==='DELETE') {
      const [row] = await query(`DELETE FROM shared_items WHERE project=$1 AND kind=$2 AND id=$3
        AND version=$4 AND (author=$5 OR $6) RETURNING id`,[...key,req.uid,req.manager]);
      if (!row) return res.status(409).json({error:'Запись изменилась или нет прав на удаление'});
      events.changed(req.project,section,'deleted',row,req.uid);
      return res.json(row);
    }
    if (title.length>150 || !title || content.length>40000) return invalid(res);
    const fields = [title,content];
    if (create) {
      const [row] = await query(`INSERT INTO shared_items(project,kind,author,title,content)
        VALUES($1,$2,$3,$4,$5) RETURNING *`,[req.project,section,req.uid,...fields]);
      events.changed(req.project,section,'created',row,req.uid);
      return res.status(201).json(row);
    }
    const [row] = await query(`UPDATE shared_items SET title=$5,content=$6,version=version+1
      WHERE project=$1 AND kind=$2 AND id=$3 AND version=$4 RETURNING *`,[...key,...fields]);
    if (!row) return conflict(res);
    events.changed(req.project,section,'updated',row,req.uid);
    res.json(row);
  });
  router.use((req,res)=>missing(res));
  return router;
}
