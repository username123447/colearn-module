import express from 'express';

export function listAlerts(query,uid) {
  return query(`SELECT n.id,n.seen,n.created,n.event,n.actor,s.id AS item,p.id AS project,
      CASE WHEN n.evaluation IS NOT NULL THEN 'evaluation' ELSE s.kind END AS kind,
      s.author,p.title AS project_name,n.evaluation,
      COALESCE(e.title,NULLIF(s.title,''),left(s.content,100)) AS title
      FROM alerts n LEFT JOIN shared_items s ON n.item=s.id
      LEFT JOIN evaluation_rounds e ON e.id=n.evaluation
      JOIN projects p ON p.id=COALESCE(s.project,e.project)
      JOIN members m ON m.project=p.id AND m.person=n.person
      WHERE n.person=$1 AND ((n.evaluation IS NOT NULL AND m.role<>'observer')
        OR (s.kind<>'direct' OR s.recipient=$1)) ORDER BY n.id DESC LIMIT 100`,[uid]);
}

export async function activity(app, query, events) {
  for (const sql of [
    'ALTER TABLE entries ADD COLUMN IF NOT EXISTS favorite boolean NOT NULL DEFAULT false',
    'CREATE TABLE IF NOT EXISTS uploads(item integer PRIMARY KEY REFERENCES shared_items ON DELETE CASCADE, data bytea NOT NULL)',
    `CREATE TABLE IF NOT EXISTS stars(person integer REFERENCES accounts ON DELETE CASCADE,
      item integer REFERENCES shared_items ON DELETE CASCADE, PRIMARY KEY(person,item))`,
    `CREATE TABLE IF NOT EXISTS alerts(id serial PRIMARY KEY, person integer REFERENCES accounts ON DELETE CASCADE,
      item integer REFERENCES shared_items ON DELETE CASCADE, seen boolean DEFAULT false, created timestamptz DEFAULT now())`,
    `ALTER TABLE alerts ADD COLUMN IF NOT EXISTS event text DEFAULT 'created',
      ADD COLUMN IF NOT EXISTS evaluation integer REFERENCES evaluation_rounds ON DELETE CASCADE,
      ADD COLUMN IF NOT EXISTS actor integer REFERENCES accounts`,
    'CREATE INDEX IF NOT EXISTS alerts_person ON alerts(person,id DESC)',
    `CREATE OR REPLACE FUNCTION notify_members() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP='INSERT' THEN
        INSERT INTO alerts(person,item) SELECT person,NEW.id FROM members
        WHERE project=NEW.project AND person<>NEW.author
          AND (NEW.kind<>'direct' OR person=NEW.recipient);
      ELSIF NEW.kind='tasks' THEN
        INSERT INTO alerts(person,item,event,actor)
          SELECT person,NEW.id,'updated',NEW.last_editor FROM members
          WHERE project=NEW.project AND person IN (NEW.author,NEW.assignee) AND person<>NEW.last_editor;
      END IF;
      RETURN NEW;
    END $$`,
    `CREATE OR REPLACE TRIGGER shared_alert AFTER INSERT OR UPDATE OF assignee ON shared_items
       FOR EACH ROW EXECUTE FUNCTION notify_members()`
  ]) await query(sql);

  app.get('/api/alerts',async(req,res)=>{
    res.json(await listAlerts(query,req.uid));
  });
  app.post('/api/alerts/read',express.json({limit:'1kb'}),async(req,res)=>{
    if (!Number.isSafeInteger(req.body?.through)) return res.sendStatus(400);
    await query('UPDATE alerts SET seen=true WHERE person=$1 AND id<=$2',[req.uid,req.body.through]);
    events.read(req.uid,req.body.through);
    res.sendStatus(204);
  });
  app.get('/api/favorites',async(req,res)=>{
    res.json(await query(`SELECT e.id,e.kind,coalesce(e.title,left(e.content,120)) AS title,NULL::integer AS project,NULL::text AS project_name
      FROM entries e WHERE e.account_id=$1 AND e.favorite
      UNION ALL SELECT s.id,s.kind,s.title,s.project,p.title FROM stars f
      JOIN shared_items s ON f.item=s.id JOIN projects p ON p.id=s.project
      JOIN members m ON m.project=s.project AND m.person=f.person WHERE f.person=$1
      ORDER BY project_name,title`,[req.uid]));
  });
  app.put('/api/favorites/:scope/:id',express.json({limit:'1kb'}),async(req,res)=>{
    const {scope,id}=req.params;
    const favorite=req.body?.favorite;
    if (!['personal','team'].includes(scope) || !/^[1-9]\d{0,8}$/.test(id) || typeof favorite!=='boolean')
      return res.status(400).json({error:'Некорректная запись'});
    const args=[req.uid,id];
    let rows;
    if (scope==='personal') {
      rows=await query('UPDATE entries SET favorite=$3 WHERE account_id=$1 AND id=$2 RETURNING id',[...args,favorite]);
    } else {
      rows=await query(`SELECT s.id FROM shared_items s JOIN members m ON m.project=s.project
        WHERE m.person=$1 AND s.id=$2 AND kind NOT IN ('chat','direct')`,args);
      if (rows.length) await query(favorite?'INSERT INTO stars VALUES($1,$2) ON CONFLICT DO NOTHING':
        'DELETE FROM stars WHERE person=$1 AND item=$2',args);
    }
    if (!rows.length) return res.status(404).json({error:'Запись недоступна'});
    res.json({favorite});
  });
}

export const fileUpload = [
  express.raw({type:'application/octet-stream',limit:'10mb'}),
  (req,res,next) => {
    let title;
    try {title=decodeURIComponent(req.get('X-File-Name') || '').trim()} catch {title=''}
    if (!title || title.length>150 || /[\\/\x00-\x1f\x7f]/.test(title) || /^\.+$/.test(title)
        || !Buffer.isBuffer(req.body) || !req.body.length)
      return res.status(400).json({error:'Выберите непустой файл с названием до 150 символов'});
    req.uploadTitle = title;
    next();
  }
];

// Mounted after the project membership check. Never expose uploads as static content.
export function files(router,query,missing,events) {
  router.post('/:project/files',...fileUpload,async(req,res)=>{
    const title = req.uploadTitle;
    const [row]=await query(`WITH added AS (
      INSERT INTO shared_items(project,author,kind,title,content) VALUES($1,$2,'files',$3,'') RETURNING id
    ) INSERT INTO uploads SELECT id,$4::bytea FROM added RETURNING item AS id`,
      [req.project,req.uid,title,req.body]);
    events.changed(req.project,'files','created',row,req.uid);
    res.status(201).json(row);
  });
  router.get('/:project/files/:file',async(req,res)=>{
    if (!/^[1-9]\d{0,8}$/.test(req.params.file)) return missing(res);
    const [row]=await query(`SELECT title,data FROM uploads JOIN shared_items ON item=id
      WHERE project=$1 AND item=$2 AND kind='files'`,[req.project,req.params.file]);
    if (!row) return missing(res);
    res.attachment(row.title).type('application/octet-stream').send(Buffer.from(row.data));
  });
}
