import express from 'express';

export async function activity(app, query) {
  for (const sql of [
    'ALTER TABLE entries ADD COLUMN IF NOT EXISTS favorite boolean NOT NULL DEFAULT false',
    'CREATE TABLE IF NOT EXISTS uploads(item integer PRIMARY KEY REFERENCES shared_items ON DELETE CASCADE, data bytea NOT NULL)',
    `CREATE TABLE IF NOT EXISTS stars(person integer REFERENCES accounts ON DELETE CASCADE,
      item integer REFERENCES shared_items ON DELETE CASCADE, PRIMARY KEY(person,item))`,
    `CREATE TABLE IF NOT EXISTS alerts(id serial PRIMARY KEY, person integer REFERENCES accounts ON DELETE CASCADE,
      item integer REFERENCES shared_items ON DELETE CASCADE, seen boolean DEFAULT false, created timestamptz DEFAULT now())`,
    'CREATE INDEX IF NOT EXISTS alerts_person ON alerts(person,id DESC)',
    `CREATE OR REPLACE FUNCTION notify_members() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP='INSERT' THEN
        INSERT INTO alerts(person,item) SELECT person,NEW.id FROM members
        WHERE project=NEW.project AND person<>NEW.author;
      ELSIF NEW.assignee IS NOT NULL AND NEW.assignee IS DISTINCT FROM OLD.assignee THEN
        INSERT INTO alerts(person,item) VALUES(NEW.assignee,NEW.id);
      END IF;
      RETURN NEW;
    END $$`,
    `CREATE OR REPLACE TRIGGER shared_alert AFTER INSERT OR UPDATE OF assignee ON shared_items
       FOR EACH ROW EXECUTE FUNCTION notify_members()`
  ]) await query(sql);

  app.get('/api/alerts',async(req,res)=>{
    res.json(await query(`SELECT n.id,n.seen,n.created,s.id AS item,s.project,s.kind,p.title AS project_name,
      COALESCE(NULLIF(s.title,''),left(s.content,100)) AS title
      FROM alerts n JOIN shared_items s ON n.item=s.id JOIN projects p ON p.id=s.project
      JOIN members m ON m.project=p.id AND m.person=n.person
      WHERE n.person=$1 ORDER BY n.id DESC LIMIT 100`,[req.uid]));
  });
  app.post('/api/alerts/read',express.json({limit:'1kb'}),async(req,res)=>{
    if (!Number.isSafeInteger(req.body?.through)) return res.sendStatus(400);
    await query('UPDATE alerts SET seen=true WHERE person=$1 AND id<=$2',[req.uid,req.body.through]);
    res.sendStatus(204);
  });
  app.get('/api/favorites',async(req,res)=>{
    res.json(await query(`SELECT e.id,e.kind,left(e.content,120) AS title,NULL::integer AS project,NULL::text AS project_name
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
        WHERE m.person=$1 AND s.id=$2 AND kind<>'chat'`,args);
      if (rows.length) await query(favorite?'INSERT INTO stars VALUES($1,$2) ON CONFLICT DO NOTHING':
        'DELETE FROM stars WHERE person=$1 AND item=$2',args);
    }
    if (!rows.length) return res.status(404).json({error:'Запись недоступна'});
    res.json({favorite});
  });
}

// Mounted after the project membership check. Never expose uploads as static content.
export function files(router,query,missing) {
  router.post('/:project/files',express.raw({type:'application/octet-stream',limit:'10mb'}),async(req,res)=>{
    let title;
    try {title=decodeURIComponent(req.get('X-File-Name') || '').trim()} catch {title=''}
    if (!title || title.length>150 || /[\\/\x00-\x1f\x7f]/.test(title) || /^\.+$/.test(title)
        || !Buffer.isBuffer(req.body) || !req.body.length)
      return res.status(400).json({error:'Выберите непустой файл с названием до 150 символов'});
    const [row]=await query(`WITH added AS (
      INSERT INTO shared_items(project,author,kind,title,content) VALUES($1,$2,'files',$3,'') RETURNING id
    ) INSERT INTO uploads SELECT id,$4::bytea FROM added RETURNING item AS id`,
      [req.project,req.uid,title,req.body]);
    res.status(201).json(row);
  });
  router.get('/:project/files/:file',async(req,res)=>{
    if (!/^[1-9]\d{0,8}$/.test(req.params.file)) return missing(res);
    const [row]=await query(`SELECT title,data FROM uploads JOIN shared_items ON item=id
      WHERE project=$1 AND item=$2`,[req.project,req.params.file]);
    if (!row) return missing(res);
    res.attachment(row.title).type('application/octet-stream').send(Buffer.from(row.data));
  });
}
