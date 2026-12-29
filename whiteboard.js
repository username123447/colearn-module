import express from 'express';

const invalid = res=>res.status(400).json({error:'Проверьте параметры объекта доски'});
const missing = res=>res.status(404).json({error:'Объект не найден на этой доске'});
const conflict = res=>res.status(409).json({error:'Доска изменилась. Обновите данные перед повтором'});
const id = value=>Number.isSafeInteger(value) && value>0 && value<=2147483647;
const string = (s,max)=>typeof s==='string' && s.length<=max && !s.includes('\0') && s.isWellFormed();
const validSize = n=>Number.isFinite(n) && n>=1 && n<=10000;
const coordinate = n=>Number.isFinite(n) && Math.abs(n)<=1000000;

function node(body) {
  const {kind,x,y,width=220,height=120,color='#fff1a8',text='',shape='rectangle',task=null} = body;
  if (!['sticky','text','markdown','latex','shape','task'].includes(kind) ||
      !coordinate(x) || !coordinate(y) || !validSize(width) || !validSize(height) ||
      !string(color,7) || !/^#[0-9a-f]{6}$/i.test(color) || !string(text,10000) ||
      !['rectangle','ellipse','diamond','triangle'].includes(shape)) return;
  if (kind==='task' ? !id(task) || text!=='' : task!==null) return;
  return {x,y,width,height,color,text,...(kind==='shape' ? {shape} : {})};
}

export async function registerWhiteboard(router,query,events) {
  await query(`CREATE TABLE IF NOT EXISTS board_nodes(
    id serial PRIMARY KEY,project integer NOT NULL REFERENCES projects ON DELETE CASCADE,
    author integer NOT NULL REFERENCES accounts,kind text NOT NULL,data jsonb NOT NULL,
    task integer REFERENCES shared_items ON DELETE CASCADE,version integer NOT NULL DEFAULT 1,
    UNIQUE(project,id),UNIQUE(project,task))`);
  await query(`CREATE TABLE IF NOT EXISTS board_edges(
    id serial PRIMARY KEY,project integer NOT NULL,author integer NOT NULL REFERENCES accounts,
    source integer NOT NULL,target integer NOT NULL,label text NOT NULL,version integer NOT NULL DEFAULT 1,
    FOREIGN KEY(project,source) REFERENCES board_nodes(project,id) ON DELETE CASCADE,
    FOREIGN KEY(project,target) REFERENCES board_nodes(project,id) ON DELETE CASCADE,
    CHECK(source<>target), UNIQUE(project,source,target))`);
  await query('CREATE INDEX IF NOT EXISTS board_incoming ON board_edges(project,target)');
  const api = express.Router();
  router.use('/:project/whiteboard',api);
  api.get('/',async(req,res)=>{
    // Read both lists from a single snapshot so links always have endpoints.
    const [board] = await query(`SELECT
      COALESCE((SELECT jsonb_agg(to_jsonb(n) || jsonb_build_object('card',
        CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('title',s.title,'status',s.status,
          'assignee',s.assignee,'due_date',s.due_date,'version',s.version) END) ORDER BY n.id)
        FROM board_nodes n LEFT JOIN shared_items s ON s.id=n.task AND s.project=n.project AND s.kind='tasks'
        WHERE n.project=$1),'[]') AS nodes,
      COALESCE((SELECT jsonb_agg(e ORDER BY e.id) FROM board_edges e WHERE e.project=$1),'[]') AS edges`,[req.project]);
    res.json(board);
  });
  function send(req,res,collection,action,row) {
    events.board(req.project,collection,action,row);
    res.status(action==='created'?201:200).json(row);
  }
  api.post('/nodes',async(req,res)=>{
    const body = req.body ?? {};
    const data = node(body);
    if (!data) return invalid(res);
    if (body.task) {
      const [task] = await query("SELECT 1 FROM shared_items WHERE project=$1 AND id=$2 AND kind='tasks'",
        [req.project,body.task]);
      if (!task) return missing(res);
    }
    const [row] = await query(`INSERT INTO board_nodes(project,author,kind,data,task)
      VALUES($1,$2,$3,$4::jsonb,$5) ON CONFLICT DO NOTHING RETURNING *`,
      [req.project,req.uid,body.kind,JSON.stringify(data),body.task ?? null]);
    if (!row) return conflict(res);
    send(req,res,'nodes','created',row);
  });
  api.post('/edges',async(req,res)=>{
    const {source,target,label=''} = req.body ?? {};
    if (!id(source) || !id(target) || source===target || !string(label,200)) return invalid(res);
    const [row] = await query(`INSERT INTO board_edges(project,author,source,target,label)
      SELECT $1,$2,$3,$4,$5 WHERE
      (SELECT count(*) FROM board_nodes WHERE project=$1 AND id IN ($3,$4))=2
      ON CONFLICT DO NOTHING RETURNING *`,[req.project,req.uid,source,target,label]);
    if (!row) return conflict(res);
    send(req,res,'edges','created',row);
  });
  for (const collection of ['nodes','edges']) {
    const table = 'board_'+collection;
    const path = '/'+collection+'/:id';
    api.all(path,async(req,res)=>{
      if (!['PATCH','DELETE'].includes(req.method) || !/^[1-9]\d{0,9}$/.test(req.params.id)
          || !id(Number(req.params.id))) return missing(res);
      const {version,...patch} = req.body ?? {};
      if (!id(version)) return invalid(res);
      const args = [req.project,req.params.id,version];
      const [old] = await query(`SELECT * FROM ${table} WHERE project=$1 AND id=$2`,args.slice(0,2));
      if (!old) return missing(res);
      if (req.method==='DELETE' && old.author!==req.uid && !req.manager)
        return res.status(403).json({error:'Удалить объект может автор или организатор'});
      if (old.version!==version) return conflict(res);
      const filter = 'WHERE project=$1 AND id=$2 AND version=$3';
      let saved;
      if (req.method==='DELETE') {
        [saved] = await query(`DELETE FROM ${table} ${filter} RETURNING id,version`,args);
      } else {
        const keys = Object.keys(patch);
        if (!keys.length) return invalid(res);
        if (collection==='nodes') {
          if (keys.some(key=>!Object.hasOwn(old.data,key))) return invalid(res);
          const data = node({...old.data,...patch,kind:old.kind,task:old.task});
          if (!data) return invalid(res);
          [saved] = await query(`UPDATE board_nodes SET data=$4::jsonb,version=version+1 ${filter} RETURNING *`,
            [...args,JSON.stringify(data)]);
        } else {
          if (keys.length!==1 || !string(patch.label,200)) return invalid(res);
          [saved] = await query(`UPDATE board_edges SET label=$4,version=version+1 ${filter} RETURNING *`,
            [...args,patch.label]);
        }
      }
      if (!saved) return conflict(res);
      send(req,res,collection,req.method==='DELETE'?'deleted':'updated',saved);
    });
  }
  api.use((req,res)=>missing(res));
}
