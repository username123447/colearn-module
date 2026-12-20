import {randomBytes,createHash} from 'node:crypto';

const digest = code => createHash('sha256').update(code).digest('hex');
const missing = res => res.status(404).json({error:'Проект или участник недоступны'});
const forbidden = res => res.status(403).json({error:'Недостаточно прав в проекте'});
const invalid = res => res.status(400).json({error:'Проверьте параметры проекта'});
const conflict = (res,error) => res.status(409).json({error});
const validId = value => /^[1-9]\d{0,8}$/.test(value);
const roleSql = "CASE WHEN p.owner_id=m.person THEN 'owner' ELSE m.role END";
const projectFields = `p.id,p.title,p.owner_id,p.owner_id=m.person AS owner,${roleSql} AS role`;

function titleOf(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  return title.length <= 100 && !title.includes('\0') ? title : '';
}

// One server process owns the Socket.IO rooms. Order concurrent writes to the
// same project so access checks and event delivery see the same membership.
function projectQueue() {
  const tails = new Map();
  return async function waitTurn(id,res) {
    const previous = tails.get(id);
    const {promise,resolve} = Promise.withResolvers();
    tails.set(id,promise);
    if (previous) await previous;
    function release() {
      if (tails.get(id) === promise) tails.delete(id);
      resolve();
    }
    if (res.destroyed) {
      release();
      return false;
    }
    res.once('close',release);
    return true;
  };
}

export async function registerProjects(router,query,events) {
  const waitTurn = projectQueue();
  await query(`ALTER TABLE members ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member'
    CHECK (role IN ('admin','member','observer'))`);
  await query(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member'
    CHECK (role IN ('member','observer'))`);

  router.get('/',async(req,res)=>{
    res.json(await query(`SELECT ${projectFields} FROM projects p
      JOIN members m ON m.project=p.id WHERE m.person=$1 ORDER BY p.id DESC`,[req.uid]));
  });
  router.post('/',async(req,res)=>{
    const title = titleOf(req.body);
    if (!title) return invalid(res);
    const [row] = await query(`WITH added AS (
      INSERT INTO projects(title,owner_id) VALUES($1,$2) RETURNING id
    ) INSERT INTO members(project,person) SELECT id,$2 FROM added RETURNING project AS id`,[title,req.uid]);
    events.joined(req.uid,row.id);
    res.status(201).json(row);
  });
  router.post('/join',async(req,res)=>{
    const code = req.body?.code;
    if (typeof code !== 'string' || !code.trim()) return invalid(res);
    const hash = digest(code.trim());
    const expired = () => res.status(400).json({error:'Код недействителен или вы уже в проекте'});
    const [invite] = await query('SELECT project FROM invites WHERE digest=$1 AND expiry>now()',[hash]);
    if (!invite) return expired();
    if (!await waitTurn(invite.project,res)) return;
    const [row] = await query(`WITH claimed AS (
      DELETE FROM invites i WHERE digest=$1 AND expiry>now()
        AND NOT EXISTS (SELECT 1 FROM members WHERE project=i.project AND person=$2)
      RETURNING project,role
    ) INSERT INTO members(project,person,role) SELECT project,$2,role FROM claimed RETURNING project AS id,role`,
      [hash,req.uid]);
    if (!row) return expired();
    events.joined(req.uid,row.id);
    res.json(row);
  });

  router.use('/:project',async(req,res,next)=>{
    if (!validId(req.params.project)) return missing(res);
    req.project = Number(req.params.project);
    const readOnly = ['GET','HEAD'].includes(req.method);
    if (!readOnly && !await waitTurn(req.project,res)) return;
    const [project] = await query(`SELECT ${projectFields} FROM projects p
      JOIN members m ON m.project=p.id WHERE p.id=$1 AND m.person=$2`,[req.project,req.uid]);
    if (!project) return missing(res);
    req.projectInfo = project;
    req.manager = project.owner || project.role === 'admin';
    const personalAction = req.method === 'POST' && /^\/(leave|chat\/read|direct\/\d+\/read)\/?$/.test(req.path);
    if (project.role === 'observer' && !readOnly && !personalAction) return forbidden(res);
    next();
  });
  router.get('/:project',(req,res)=>res.json(req.projectInfo));
  router.patch('/:project',async(req,res)=>{
    if (!req.manager) return forbidden(res);
    const title = titleOf(req.body);
    if (!title) return invalid(res);
    const [row] = await query('UPDATE projects SET title=$2 WHERE id=$1 RETURNING id,title',[req.project,title]);
    events.project(req.project,'updated',{title});
    res.json(row);
  });
  router.delete('/:project',async(req,res)=>{
    if (!req.projectInfo.owner) return forbidden(res);
    await query('DELETE FROM projects WHERE id=$1 AND owner_id=$2',[req.project,req.uid]);
    events.deleted(req.project);
    res.sendStatus(204);
  });
  router.get('/:project/members',async(req,res)=>{
    const members = await query(`SELECT a.id,a.name,a.id=$2 AS me,${roleSql} AS role
      FROM members m JOIN projects p ON p.id=m.project JOIN accounts a ON m.person=a.id
      WHERE m.project=$1 ORDER BY a.id`,[req.project,req.uid]);
    res.json(members.map(member=>({...member,online:events.online(member.id)})));
  });

  router.post('/:project/invite',async(req,res)=>{
    if (!req.manager) return forbidden(res);
    const role = req.body?.role ?? 'member';
    if (!['member','observer'].includes(role)) return invalid(res);
    const code = randomBytes(18).toString('base64url');
    const [invite] = await query(`INSERT INTO invites(project,digest,expiry,role)
      VALUES($1,$2,now()+interval '24 hours',$3)
      ON CONFLICT(project) DO UPDATE SET digest=excluded.digest,expiry=excluded.expiry,role=excluded.role
      RETURNING expiry,role`,[req.project,digest(code),role]);
    res.json({code,...invite});
  });
  router.get('/:project/invite',async(req,res)=>{
    if (!req.manager) return forbidden(res);
    const [invite] = await query('SELECT role,expiry FROM invites WHERE project=$1 AND expiry>now()',[req.project]);
    res.json(invite ?? null);
  });
  router.delete('/:project/invite',async(req,res)=>{
    if (!req.manager) return forbidden(res);
    await query('DELETE FROM invites WHERE project=$1',[req.project]);
    res.sendStatus(204);
  });
  router.post('/:project/transfer',async(req,res)=>{
    if (!req.projectInfo.owner) return forbidden(res);
    const person = req.body?.person;
    if (!Number.isInteger(person) || !validId(person) || person === req.uid) return invalid(res);
    const [row] = await query(`WITH promoted AS (
      UPDATE members SET role='member' WHERE project=$1 AND person=$2 AND role<>'observer' RETURNING person
    ), revoked AS (DELETE FROM invites WHERE project=$1 AND EXISTS (SELECT 1 FROM promoted))
    UPDATE projects SET owner_id=$2 WHERE id=$1 AND owner_id=$3 AND EXISTS (SELECT 1 FROM promoted)
      RETURNING id,owner_id`,[req.project,person,req.uid]);
    if (!row) return conflict(res,'Выберите участника или администратора проекта');
    events.project(req.project,'transferred',{owner_id:person,previous_owner:req.uid});
    res.json(row);
  });

  async function target(req,res,next) {
    if (!req.manager) return forbidden(res);
    const person = Number(req.params.person);
    if (!validId(req.params.person)) return missing(res);
    if (person === req.projectInfo.owner_id || person === req.uid) return forbidden(res);
    const [member] = await query('SELECT person,role FROM members WHERE project=$1 AND person=$2',[req.project,person]);
    if (!member) return missing(res);
    if (member.role === 'admin' && !req.projectInfo.owner) return forbidden(res);
    req.target = person;
    req.previousRole = member.role;
    next();
  }

  async function changeMembership(req,res,role) {
    const person = req.target ?? req.uid;
    if (person === req.projectInfo.owner_id) return conflict(res,'Сначала передайте владение проектом');
    if (role && role === req.previousRole) return res.json({person,role,unassigned:0});
    const mutation = role
      ? 'UPDATE members SET role=$3 WHERE project=$1 AND person=$2 RETURNING person'
      : 'DELETE FROM members WHERE project=$1 AND person=$2 RETURNING person';
    const args = [req.project,person,role,req.uid];
    const tasks = await query(`WITH changed AS (${mutation}),
      revoked AS (DELETE FROM invites WHERE project=$1 AND EXISTS (SELECT 1 FROM changed))
      UPDATE shared_items SET assignee=NULL,last_editor=$4,version=version+1
      WHERE project=$1 AND kind='tasks' AND assignee IN (SELECT person FROM changed)
        AND ($3::text IS NULL OR $3='observer') RETURNING *`,args);
    if (role) events.project(req.project,'role',{person,role});
    else events.left(req.project,person);
    for (const task of tasks) events.changed(req.project,'tasks','updated',task,req.uid);
    res.json({person,role,unassigned:tasks.length});
  }
  router.patch('/:project/members/:person',target,async(req,res)=>{
    const role = req.body?.role;
    if (!['member','admin','observer'].includes(role)) return invalid(res);
    if (role === 'admin' && !req.projectInfo.owner) return forbidden(res);
    await changeMembership(req,res,role);
  });
  router.delete('/:project/members/:person',target,(req,res)=>changeMembership(req,res,null));
  router.post('/:project/leave',(req,res)=>changeMembership(req,res,null));
  router.delete('/:project/moderation/chat/:item',async(req,res)=>{
    if (!req.manager) return forbidden(res);
    const {version} = req.body ?? {};
    if (!validId(req.params.item) || !Number.isInteger(version) || !validId(version)) return invalid(res);
    const [row] = await query(`DELETE FROM shared_items WHERE project=$1 AND kind='chat'
      AND id=$2 AND version=$3 RETURNING id`,[req.project,req.params.item,version]);
    if (!row) return conflict(res,'Сообщение удалено или изменилось');
    events.chat(req.project,req.uid,0,'deleted',row);
    res.json(row);
  });
}
