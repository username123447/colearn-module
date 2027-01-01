import {editorNote,editorInput,sizes} from './note-editor.js';
import express from 'express';
import {Document, Packer, Paragraph, TextRun} from 'docx';

const fields = 'id, title, annotation, created_at, content, formatting, done, favorite';
const present = (req,note)=>req.query.view==='workspace' ? editorNote(note) : note;
function validRun(run) {
  if (!run || Object.keys(run).some(key => !['insert','attributes'].includes(key))) return false;
  if (typeof run?.insert !== 'string' || !run.insert) return false;
  const attrs = run.attributes === undefined ? {} : run.attributes;
  return attrs !== null && typeof attrs === 'object' && !Array.isArray(attrs) &&
    Object.entries(attrs).every(([key,value]) => key === 'size'
      ? sizes.includes(value)
      : ['bold','italic','underline','strike'].includes(key) && value === true);
}

function validNote({content,title,annotation,formatting}) {
  if ([content,title,annotation].some(value => typeof value === 'string' && /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))) return false;
  if (typeof content !== 'string' || !content.trim() || content.length > 10000) return false;
  if (title != null && (typeof title !== 'string' || !title.trim() || title.length > 120)) return false;
  if (annotation !== undefined && (typeof annotation !== 'string' || annotation.length > 1000)) return false;
  return formatting == null || (Array.isArray(formatting) && formatting.every(validRun)
    && formatting.map(run => run.insert).join('') === content);
}

function wordFile(note) {
  const lines = [[]];
  for (const run of note.formatting ?? [{insert:note.content}]) {
    const style = run.attributes ?? {};
    run.insert.split('\n').forEach((text,index) => {
      if (index) lines.push([]);
      lines.at(-1).push(new TextRun({
        text, bold:style.bold, italics:style.italic, strike:style.strike,
        underline:style.underline ? {} : undefined, size:2 * Number(style.size || 12)
      }));
    });
  }
  const children = lines.map(runs => new Paragraph({children:runs}));
  return Packer.toBuffer(new Document({sections:[{children}]}));
}

export function registerNotes(app,query) {
  const notes = express.Router();
  notes.use(express.json({limit:'1mb'}));
  notes.param('id',(req,res,next,id) => {
    if (/^[1-9]\d{0,8}$/.test(id)) return next();
    res.status(404).json({error:'Заметка не найдена'});
  });
  const where = "WHERE account_id=$1 AND id=$2 AND kind='notes'";
  notes.get('/',async (req,res) => {
    const rows = await query(`SELECT ${fields} FROM entries WHERE account_id=$1 AND kind='notes' ORDER BY id DESC`,[req.uid]);
    res.json(rows.map(row=>present(req,row)));
  });
  async function findNote(req,res,next) {
    const [note] = await query('SELECT '+fields+' FROM entries '+where,[req.uid,req.params.id]);
    if (!note) return res.status(404).json({error:'Заметка не найдена'});
    res.locals.note = note;
    next();
  }
  notes.get('/:id',findNote,(req,res) => res.json(present(req,res.locals.note)));
  notes.get('/:id/download',findNote,async (req,res) => {
    const {note} = res.locals;
    const name = (note.title || 'Заметка '+note.id).replace(/\.docx$/i,'');
    res.attachment(name+'.docx').send(await wordFile(note));
  });
  async function save(req,res) {
    const body = req.query.view==='workspace' ? editorInput(req.body ?? {}) : req.body ?? {};
    if (!validNote(body)) return res.status(400).json({error:'Проверьте название, оформление и текст заметки (до 10 000 символов)'});
    const args = [req.uid,body.content,body.title?.trim(),body.annotation,JSON.stringify(body.formatting ?? null)];
    if (req.method === 'POST') {
      const [row] = await query(`INSERT INTO entries(account_id,kind,content,title,annotation,formatting)
        VALUES($1,'notes',$2,$3,coalesce($4,''),$5) RETURNING ${fields}`,args);
      return res.status(201).json(present(req,row));
    }
    const [row] = await query(`UPDATE entries SET content=$2,title=coalesce($3,title),
      annotation=coalesce($4,annotation),
      formatting=CASE WHEN $7 AND content=$2 THEN formatting ELSE $5::jsonb END
      WHERE account_id=$1 AND kind='notes' AND id=$6 RETURNING ${fields}`,[...args,req.params.id,body.formatting === undefined]);
    if (!row) return res.status(404).json({error:'Заметка не найдена'});
    res.json(present(req,row));
  }
  notes.post('/',save);
  notes.put('/:id',save);
  notes.patch('/:id',async(req,res)=>{
    const {annotation} = req.body ?? {};
    if (Object.keys(req.body ?? {}).length!==1 || typeof annotation!=='string' ||
        annotation.length>1000 || annotation.includes('\0') || !annotation.isWellFormed())
      return res.status(400).json({error:'Проверьте аннотацию'});
    const [row] = await query('UPDATE entries SET annotation=$3 '+where+' RETURNING '+fields,
      [req.uid,req.params.id,annotation]);
    if (!row) return res.status(404).json({error:'Заметка не найдена'});
    res.json(present(req,row));
  });
  notes.delete('/:id',async (req,res) => {
    const [row] = await query('DELETE FROM entries '+where+' RETURNING '+fields,[req.uid,req.params.id]);
    if (!row) return res.status(404).json({error:'Заметка не найдена'});
    res.json(row);
  });
  app.use('/api/notes',notes);
}
