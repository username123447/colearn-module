import express from 'express';
import {fileUpload} from './activity.js';

const positiveId = value => typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value);
const notFound = res => res.status(404).json({error:'Переписка или сообщение недоступны'});
const invalid = res => res.status(400).json({error:'Проверьте параметры сообщения'});
const conflict = res => res.status(409).json({error:'Сообщение изменилось или недоступно для редактирования'});

// $1 project, $2 current account, $3 other participant (0 for the public room).
const conversation = `s.project=$1 AND (
  ($3::int=0 AND s.kind='chat') OR
  ($3::int<>0 AND s.kind='direct' AND
    ((s.author=$2 AND s.recipient=$3) OR (s.author=$3 AND s.recipient=$2))))`;

export async function chatHistory(query,project,uid,peer=0,before=null,limit=100) {
  const rows = await query(`SELECT s.*,a.name,false AS favorite,
    ARRAY(SELECT r.person FROM chat_reads r
      WHERE r.project=s.project AND r.person<>s.author AND r.last_id>=s.id
        AND ((s.kind='chat' AND r.peer=0) OR (r.person=s.recipient AND r.peer=s.author))
      ORDER BY r.person) AS read_by
    FROM shared_items s JOIN accounts a ON a.id=s.author
    WHERE ${conversation} AND ($4::integer IS NULL OR s.id<$4)
    ORDER BY s.id DESC LIMIT $5`,[project,uid,peer,before,limit]);
  return rows.reverse();
}

export function unread(query,project,uid) {
  return query(`SELECT c.peer,count(*)::int AS unread FROM (
      SELECT id,CASE WHEN kind='chat' THEN 0 ELSE author END AS peer
      FROM shared_items WHERE project=$1 AND author<>$2
        AND (kind='chat' OR (kind='direct' AND recipient=$2))
    ) c LEFT JOIN chat_reads r ON r.project=$1 AND r.person=$2 AND r.peer=c.peer
    WHERE c.id>coalesce(r.last_id,0) GROUP BY c.peer ORDER BY c.peer`,[project,uid]);
}

export async function registerChat(router,query,events) {
  await query(`ALTER TABLE shared_items
    ADD COLUMN IF NOT EXISTS recipient integer REFERENCES accounts,
    ADD COLUMN IF NOT EXISTS file_name text,
    ADD COLUMN IF NOT EXISTS file_size integer`);
  await query(`CREATE TABLE IF NOT EXISTS chat_reads(
    project integer NOT NULL, person integer NOT NULL, peer integer NOT NULL, last_id integer NOT NULL,
    PRIMARY KEY(project,person,peer), FOREIGN KEY(project,person) REFERENCES members ON DELETE CASCADE
  )`);
  await query('CREATE INDEX IF NOT EXISTS chat_history ON shared_items(project,kind,id DESC)');
  router.get('/:project/chat/unread',async(req,res)=>{
    res.json(await unread(query,req.project,req.uid));
  });

  const chat = express.Router({mergeParams:true});
  chat.use(async(req,res,next)=>{
    const peer = req.params.peer;
    if (peer !== undefined) {
      if (!positiveId(peer) || Number(peer) === req.uid) return notFound(res);
      const [member] = await query('SELECT 1 FROM members WHERE project=$1 AND person=$2',[req.project,peer]);
      if (!member) return notFound(res);
    }
    req.peer = Number(peer || 0);
    req.thread = [req.project,req.uid,req.peer];
    next();
  });
  chat.get('/',async(req,res)=>{
    const {before,limit='100'} = req.query;
    if ((before !== undefined && !positiveId(before)) || !positiveId(limit) || Number(limit)>100) return invalid(res);
    res.json(await chatHistory(query,...req.thread,before ?? null,Number(limit)));
  });
  chat.post('/read',async(req,res)=>{
    const through = req.body?.through;
    if (!Number.isInteger(through) || through<1 || through>2147483647) return invalid(res);
    const [result] = await query(`WITH receipt AS (
      INSERT INTO chat_reads(project,person,peer,last_id)
        SELECT $1,$2,$3,s.id FROM shared_items s WHERE ${conversation} AND s.id=$4
      ON CONFLICT(project,person,peer) DO UPDATE SET last_id=greatest(chat_reads.last_id,excluded.last_id)
      RETURNING last_id
    ), marked AS (
      UPDATE alerts SET seen=true WHERE person=$2 AND item IN (
        SELECT s.id FROM shared_items s WHERE ${conversation} AND s.id<=(SELECT last_id FROM receipt))
    ) SELECT last_id AS through FROM receipt`,[...req.thread,through]);
    if (!result) return notFound(res);
    events.chat(req.project,req.uid,req.peer,'read',{...result,person:req.uid});
    res.json(result);
  });

  async function create(req,res) {
    const file = req.uploadTitle;
    const content = file || cleanText(req.body?.content);
    if (!content) return invalid(res);
    const args = [req.project,req.uid,req.peer?'direct':'chat',req.peer || null,content,file, file ? req.body.length : null];
    const insert = `INSERT INTO shared_items(project,author,kind,recipient,title,content,file_name,file_size)
      VALUES($1,$2,$3,$4,'',$5,$6,$7) RETURNING *`;
    let rows;
    if (file) {
      rows = await query(`WITH message AS (${insert}), stored AS (
        INSERT INTO uploads(item,data) SELECT id,$8::bytea FROM message
      ) SELECT * FROM message`,[...args,req.body]);
    } else {
      rows = await query(insert,args);
    }
    events.chat(req.project,req.uid,req.peer,'message',rows[0]);
    res.status(201).json(rows[0]);
  }
  chat.post('/',create);
  chat.post('/files',...fileUpload,create);
  chat.param('item',(req,res,next,id)=>positiveId(id) ? next() : notFound(res));
  chat.get('/:item/file',async(req,res)=>{
    const [file] = await query(`SELECT s.file_name,u.data FROM shared_items s JOIN uploads u ON u.item=s.id
      WHERE ${conversation} AND s.id=$4 AND s.file_name IS NOT NULL`,[...req.thread,req.params.item]);
    if (!file) return notFound(res);
    const data = Buffer.from(file.data);
    if (req.query.preview === '1') {
      const type = previewType(data);
      if (!type) return res.status(415).json({error:'Предпросмотр недоступен для этого формата'});
      return res.set('Content-Disposition','inline').type(type).send(data);
    }
    res.attachment(file.file_name).type('application/octet-stream').send(data);
  });
  const ownMessage = `${conversation} AND s.author=$2 AND s.id=$4 AND s.version=$5`;
  chat.put('/:item',async(req,res)=>{
    const content = cleanText(req.body?.content);
    if (!content || !validVersion(req.body.version)) return invalid(res);
    const [row] = await query(`UPDATE shared_items s SET content=$6,version=version+1
      WHERE ${ownMessage} RETURNING s.*`,[...req.thread,req.params.item,req.body.version,content]);
    if (!row) return conflict(res);
    events.chat(req.project,req.uid,req.peer,'updated',row);
    res.json(row);
  });
  chat.delete('/:item',async(req,res)=>{
    if (!validVersion(req.body?.version)) return invalid(res);
    const [row] = await query(`DELETE FROM shared_items s WHERE ${ownMessage} RETURNING s.id`,
      [...req.thread,req.params.item,req.body.version]);
    if (!row) return conflict(res);
    events.chat(req.project,req.uid,req.peer,'deleted',row);
    res.json(row);
  });
  chat.use((req,res)=>notFound(res));
  router.use('/:project/chat',chat);
  router.use('/:project/direct/:peer',chat);
}

function validVersion(value) {
  return Number.isInteger(value) && value>0 && value<=2147483647;
}

function cleanText(value) {
  if (typeof value !== 'string' || value.length>4000 || value.includes('\0')) return '';
  return value.trim();
}

function previewType(data) {
  const magic = data.subarray(0,12).toString('hex');
  if (magic.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (magic.startsWith('ffd8ff')) return 'image/jpeg';
  if (magic.startsWith('474946383761') || magic.startsWith('474946383961')) return 'image/gif';
  if (magic.startsWith('52494646') && magic.endsWith('57454250')) return 'image/webp';
}
