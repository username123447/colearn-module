import {editorTask,editorFields,readAttachments,saveWithFiles} from './task-editor.js';
import express from 'express';
import {fileUpload} from './activity.js';

// The original checklist uses content as the task name.
const fields = `id, content, content AS title, description, done, favorite, created_at,
  to_char(start_date, 'YYYY-MM-DD') AS start_date,
  to_char(due_date, 'YYYY-MM-DD') AS due_date`;
const owned = "account_id=$1 AND id=$2 AND kind='tasks'";
const missing = res => res.status(404).json({error:'Задача или файл недоступны'});

export function validDate(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}

function readFields(body) {
  const values = {};
  if (body.title !== undefined && body.content !== undefined && body.title !== body.content) return null;
  if ('title' in body || 'content' in body) {
    const title = 'title' in body ? body.title : body.content;
    if (typeof title !== 'string' || !title.trim() || title.length > 10000 || title.includes('\0')) return null;
    values.content = title.trim();
  }
  if ('description' in body) {
    if (typeof body.description !== 'string' || body.description.length > 10000 || body.description.includes('\0')) return null;
    values.description = body.description;
  }
  if ('done' in body) {
    if (typeof body.done !== 'boolean') return null;
    values.done = body.done;
  }
  for (const key of ['start_date','due_date']) {
    if (!(key in body)) continue;
    if (!validDate(body[key])) return null;
    values[key] = body[key];
  }
  return values;
}

export async function registerTasks(app,query) {
  await query(`ALTER TABLE entries
    ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS start_date date,
    ADD COLUMN IF NOT EXISTS due_date date CONSTRAINT task_date_order CHECK (start_date <= due_date)`);
  await query(`CREATE TABLE IF NOT EXISTS task_files (
    id serial PRIMARY KEY, task integer NOT NULL REFERENCES entries ON DELETE CASCADE,
    name text NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await query('CREATE INDEX IF NOT EXISTS task_files_task ON task_files(task,id)');
  await query("ALTER TABLE task_files ADD COLUMN IF NOT EXISTS mime text NOT NULL DEFAULT 'application/octet-stream'");
  const tasks = express.Router();
  const small = express.json({limit:'128kb'});
  const editor = express.json({limit:'5mb'});
  tasks.use((req,res,next)=>{
    req.workspace = req.query.view==='workspace';
    (req.workspace ? editor : small)(req,res,next);
  });
  function checkId(req,res,next,id) {
    if (!/^[1-9]\d{0,8}$/.test(id)) return missing(res);
    next();
  }
  tasks.param('id',checkId);
  tasks.param('file',checkId);
  function attachments(preview) {
    const extra = preview ? `,'type',f.mime,'base64',CASE WHEN octet_length(f.data)<=700000
      AND (SELECT count(*) FROM task_files WHERE task=entries.id)<=5 THEN encode(f.data,'base64') END` : '';
    return `COALESCE((SELECT json_agg(json_build_object('id',f.id,'name',f.name,
      'size',octet_length(f.data),'created_at',f.created_at${extra}) ORDER BY f.id)
      FROM task_files f WHERE f.task=entries.id),'[]') AS files`;
  }
  tasks.get('/',async (req,res) => {
    const extra = req.workspace ? ', '+attachments(false) : '';
    const rows = await query(`SELECT ${fields}${extra} FROM entries
      WHERE account_id=$1 AND kind='tasks' ORDER BY id DESC`,[req.uid]);
    res.json(req.workspace ? rows.map(editorTask) : rows);
  });
  async function detail(req,res,id,status=200) {
    const [row] = await query(`SELECT ${fields},${attachments(req.workspace)}
      FROM entries WHERE ${owned}`,[req.uid,id]);
    if (!row) return missing(res);
    for (const file of row.files) file.created_at = new Date(file.created_at).toISOString();
    res.status(status).json(req.workspace ? editorTask(row) : row);
  }
  tasks.get('/:id',(req,res)=>detail(req,res,req.params.id));

  async function save(req,res) {
    const body = req.body ?? {};
    const input = req.workspace ? editorFields(body) : body;
    const values = input && readFields(input);
    const create = req.method === 'POST';
    const withFiles = req.workspace && body.files!==undefined;
    const files = withFiles && readAttachments(body,create);
    if (withFiles && !files) return res.status(400).json({error:'Проверьте список файлов, имена и размер вложений'});
    if (!values || (!Object.keys(values).length && !withFiles) || (create && !values.content)) {
      return res.status(400).json({error:'Проверьте название, описание, даты и отметку выполнения'});
    }
    const invalidRange = () => res.status(400).json({error:'Дата начала позже срока выполнения'});
    if (values.start_date && values.due_date && values.start_date > values.due_date) return invalidRange();
    let sql, params;
    if (create) {
      sql = `INSERT INTO entries (account_id,kind,content,description,done,start_date,due_date)
        VALUES ($1,'tasks',$2,$3,$4,$5,$6)`;
      params = [req.uid,values.content,values.description ?? '',values.done ?? false,values.start_date,values.due_date];
    } else {
      params = [req.uid,req.params.id];
      // Only keys accepted by readFields become SQL column names.
      const assignments = Object.entries(values).map(([key,value])=>key+'=$'+params.push(value));
      sql = `UPDATE entries SET ${assignments.join(', ') || 'content=content'} WHERE ${owned}`;
    }
    try {
      const [row] = withFiles ? await saveWithFiles(query,sql,params,files,create)
        : await query(sql+' RETURNING '+fields,params);
      if (!row) {
        if (withFiles && (await query('SELECT 1 FROM entries WHERE '+owned,params.slice(0,2))).length)
          return res.status(409).json({error:'Список файлов изменился. Обновите задачу'});
        return missing(res);
      }
      const status = create ? 201 : 200;
      if (req.workspace) return detail(req,res,row.id,status);
      res.status(status).json(row);
    } catch (error) {
      if (error.code === '23514' && error.constraint === 'task_date_order') return invalidRange();
      throw error;
    }
  }
  tasks.post('/',save);
  tasks.put('/:id',save);
  tasks.patch('/:id',save);
  tasks.delete('/:id',async (req,res) => {
    const [row] = await query(`DELETE FROM entries WHERE ${owned} RETURNING ${fields}`,[req.uid,req.params.id]);
    if (!row) return missing(res);
    res.json(row);
  });
  tasks.post('/:id/files',...fileUpload,async (req,res) => {
    const [row] = await query(`INSERT INTO task_files(task,name,data)
      SELECT id,$3,$4::bytea FROM entries WHERE ${owned}
      RETURNING id,name,octet_length(data) AS size,created_at`,
      [req.uid,req.params.id,req.uploadTitle,req.body]);
    if (!row) return missing(res);
    res.status(201).json(row);
  });
  const fileWhere = `id=$3 AND task IN (SELECT id FROM entries WHERE ${owned})`;
  tasks.get('/:id/files/:file',async (req,res) => {
    const [file] = await query(`SELECT name,data FROM task_files WHERE ${fileWhere}`,
      [req.uid,req.params.id,req.params.file]);
    if (!file) return missing(res);
    res.attachment(file.name).type('application/octet-stream').send(Buffer.from(file.data));
  });
  tasks.delete('/:id/files/:file',async (req,res) => {
    const [file] = await query(`DELETE FROM task_files WHERE ${fileWhere} RETURNING id`,
      [req.uid,req.params.id,req.params.file]);
    if (!file) return missing(res);
    res.json(file);
  });
  app.use('/api/tasks',tasks);
}
