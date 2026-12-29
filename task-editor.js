const dateFields = [['dateFrom','start_date'],['dateTo','due_date']];

function toISO(value) {
  if (value==='' || value===null) return null;
  const short = typeof value==='string' && value.match(/^(\d\d)\.(\d\d)\.(\d\d)$/);
  return short ? '20'+short[3]+'-'+short[2]+'-'+short[1] : value;
}

export function editorFields(body) {
  const values = {...body};
  for (const [alias,key] of dateFields) {
    if (!Object.hasOwn(body,alias)) continue;
    const value = toISO(body[alias]);
    if (Object.hasOwn(body,key) && value!==body[key]) return null;
    values[key] = value;
  }
  return values;
}

export function editorTask(row) {
  const result = {...row};
  delete result.content;
  for (const [alias,key] of dateFields) {
    const value = row[key];
    result[alias] = value?.startsWith('20') ? value.slice(2).split('-').reverse().join('.') : value ?? '';
    delete result[key];
  }
  if (row.files) {
    result.fileIds = row.files.map(file=>file.id);
    for (const file of row.files) {
      if (file.base64!=null) file.dataUrl = 'data:'+file.type+';base64,'+file.base64.replaceAll('\n','');
      delete file.base64;
    }
  }
  return result;
}

export function readAttachments({files,fileIds=[]},create) {
  if (!Array.isArray(files) || files.length>5 || !Array.isArray(fileIds) || fileIds.length>5 ||
      (create && fileIds.length) || !fileIds.every(id=>Number.isSafeInteger(id) && id>0 && id<=2147483647)) return;
  const keep = [];
  const add = [];
  for (const file of files) {
    if (file?.id!==undefined) {
      if (!fileIds.includes(file.id) || keep.includes(file.id)) return;
      keep.push(file.id);
      continue;
    }
    const {name,dataUrl} = file ?? {};
    if (typeof name!=='string' || !name.trim() || name.length>150 || !name.isWellFormed() ||
        /[\\/\x00-\x1f\x7f]/.test(name) || /^\.+$/.test(name.trim()) || typeof dataUrl!=='string') return;
    const match = dataUrl.match(/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?;base64,([A-Za-z0-9+/]+={0,2})$/i);
    if (!match) return;
    const bytes = Buffer.from(match[2],'base64');
    if (!bytes.length || bytes.length>700000 || bytes.toString('base64')!==match[2]) return;
    const type = /^image\/(png|jpeg|webp|gif)$/.test(match[1]) ? match[1] : 'application/octet-stream';
    add.push({name:name.trim(),type,data:match[2]});
  }
  return {keep,add,fileIds};
}

// Keep file changes and the parent write atomic. A stale list must never delete newer uploads.
export async function saveWithFiles(query,sql,params,attachments,create) {
  const index = params.length;
  const {fileIds,keep,add} = attachments;
  const guard = create ? '' : ` AND ARRAY(SELECT f.id FROM task_files f
    WHERE f.task=entries.id ORDER BY f.id)=$${index+1}::int[]`;
  const added = create ? 1 : 3;
  const remove = create ? '' : `removed AS (
    DELETE FROM task_files WHERE task IN (SELECT id FROM saved) AND id<>ALL($${index+2}::int[])
  ),`;
  return query(`WITH saved AS (${sql}${guard} RETURNING id), ${remove}
    inserted AS (
      INSERT INTO task_files(task,name,data,mime)
      SELECT saved.id,f.name,decode(f.data,'base64'),f.type FROM saved CROSS JOIN
        jsonb_to_recordset($${index+added}::jsonb) AS f(name text,data text,type text)
    ) SELECT id FROM saved`,[...params,...(create ? [] : [fileIds,keep]),JSON.stringify(add)]);
}
