import express from 'express';
import {defaults,settings,review,summarize} from './evaluation-rules.js';

const fields = `id,project,title,mode,calculation,criteria,manual,created,deadline,
  CASE WHEN deadline<=now() THEN 'closed' ELSE 'active' END AS status`;
const forbidden = res=>res.status(403).json({error:'Недостаточно прав для оценивания'});
const missing = res=>res.status(404).json({error:'Раунд или назначение недоступны'});
const conflict = (res,error)=>res.status(409).json({error});
const validId = id=>/^[1-9]\d{0,8}$/.test(id);

export async function registerEvaluations(router,query,events) {
  await query(`CREATE TABLE IF NOT EXISTS evaluation_rounds(
    id serial PRIMARY KEY, project integer NOT NULL REFERENCES projects ON DELETE CASCADE,
    title text NOT NULL, mode text NOT NULL CHECK(mode IN ('anonymous','open')),
    calculation text NOT NULL CHECK(calculation IN ('simple','weighted')),
    criteria jsonb NOT NULL, manual boolean NOT NULL, created timestamptz NOT NULL DEFAULT now(),
    deadline timestamptz NOT NULL)`);
  await query('CREATE INDEX IF NOT EXISTS rounds_by_project ON evaluation_rounds(project,id DESC)');
  await query(`CREATE TABLE IF NOT EXISTS peer_reviews(
    evaluation integer REFERENCES evaluation_rounds ON DELETE CASCADE,
    reviewer integer REFERENCES accounts, target integer REFERENCES accounts,
    status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','draft','submitted')),
    scores jsonb NOT NULL DEFAULT '{}', comment text NOT NULL DEFAULT '',
    PRIMARY KEY(evaluation,reviewer,target), CHECK(reviewer<>target))`);

  await query('CREATE INDEX IF NOT EXISTS reviews_by_target ON peer_reviews(evaluation,target)');
  const api = express.Router();
  router.use('/:project/evaluations',api);
  api.use((req,res,next)=>req.projectInfo.role==='observer' ? forbidden(res) : next());
  api.get('/defaults',(req,res)=>res.json({mode:'anonymous',calculation:'simple',criteria:defaults}));
  api.get('/',async(req,res)=>{
    res.json(await query(`SELECT ${fields} FROM evaluation_rounds WHERE project=$1 ORDER BY id DESC`,[req.project]));
  });
  api.param('round',async(req,res,next,id)=>{
    if (!validId(id)) return missing(res);
    const [round] = await query(`SELECT ${fields} FROM evaluation_rounds WHERE project=$1 AND id=$2`,[req.project,id]);
    if (!round) return missing(res);
    req.round = round;
    next();
  });

  async function launch(req,res) {
    if (!req.manager) return forbidden(res);
    if (req.round && req.round.status==='closed') return conflict(res,'Оценивание завершено');
    if (req.round && req.body?.confirm_reset!==true) {
      return res.status(409).json({code:'reset_required',error:'Перезапуск удалит оценки и черновики этого раунда'});
    }
    const people = await query("SELECT person FROM members WHERE project=$1 AND role<>'observer'",[req.project]);
    const config = settings(req.body ?? {},people.map(row=>row.person));
    // Replacing a round also invalidates stale forms. All changes commit together.
    const [row] = await query(`WITH replaced AS (
        DELETE FROM evaluation_rounds WHERE id=$8 AND project=$1 AND deadline>now() AND $7::timestamptz>now() RETURNING id
      ), added AS (
        INSERT INTO evaluation_rounds(project,title,mode,calculation,criteria,manual,deadline)
        SELECT $1,$2,$3,$4,$5::jsonb,$6::boolean,$7::timestamptz
        WHERE $7::timestamptz>now() AND ($8::int IS NULL OR EXISTS (SELECT 1 FROM replaced))
        RETURNING *
      ), participants AS (
        SELECT person FROM members WHERE project=$1 AND role<>'observer'
      ), pairs AS (
        SELECT a.person AS reviewer,b.person AS target FROM participants a CROSS JOIN participants b
          WHERE NOT $6 AND a.person<>b.person
        UNION ALL
        SELECT reviewer,target FROM jsonb_to_recordset($9::jsonb) AS manual(reviewer int,target int) WHERE $6
      ), assigned AS (
        INSERT INTO peer_reviews(evaluation,reviewer,target)
          SELECT added.id,reviewer,target FROM added CROSS JOIN pairs RETURNING evaluation,reviewer
      ), notified AS (
        INSERT INTO alerts(person,evaluation,event)
          SELECT DISTINCT reviewer,evaluation,'evaluation_assigned' FROM assigned RETURNING person
      ) SELECT added.*,ARRAY(SELECT person FROM notified) AS recipients FROM added`,
      [req.project,config.title,config.mode,config.calculation,JSON.stringify(config.criteria),
        config.manual,config.deadline,req.round?.id ?? null,JSON.stringify(config.pairs)]);
    if (!row) return conflict(res,'Проверьте срок и актуальность раунда');
    const {recipients,...round} = row;
    events.evaluation(req.project,recipients,round.id);
    res.status(201).json({...round,status:'active'});
  }
  api.post('/',launch);
  api.put('/:round',launch);
  api.get('/:round',async(req,res)=>{
    const assignments = await query(`SELECT r.target,a.name,
      CASE WHEN r.status<>'submitted' AND e.deadline<=now() THEN 'missed' ELSE r.status END AS status,
      CASE WHEN r.status='draft' AND e.deadline>now() THEN r.scores END AS scores,
      CASE WHEN r.status='draft' AND e.deadline>now() THEN r.comment END AS comment
      FROM peer_reviews r JOIN accounts a ON a.id=r.target JOIN evaluation_rounds e ON e.id=r.evaluation
      WHERE r.evaluation=$1 AND r.reviewer=$2 ORDER BY r.target`,[req.round.id,req.uid]);
    res.json({...req.round,assignments});
  });
  api.put('/:round/reviews/:target',async(req,res)=>{
    const target = req.params.target;
    if (!validId(target) || Number(target)===req.uid) return forbidden(res);
    if (req.round.status==='closed') return conflict(res,'Срок оценивания истёк');
    const [assignment] = await query(
      'SELECT 1 FROM peer_reviews WHERE evaluation=$1 AND reviewer=$2 AND target=$3',
      [req.round.id,req.uid,target]);
    if (!assignment) return forbidden(res);
    const data = review(req.body ?? {},req.round.criteria);
    const [saved] = await query(`UPDATE peer_reviews r SET status=$4,scores=$5::jsonb,comment=$6
      FROM evaluation_rounds e JOIN members m ON m.project=e.project
      WHERE e.id=r.evaluation AND e.deadline>now() AND r.evaluation=$1 AND r.reviewer=$2
        AND r.target=$3 AND r.status<>'submitted' AND m.person=r.target AND m.role<>'observer'
      RETURNING r.target,r.status`,
      [req.round.id,req.uid,target,data.status,JSON.stringify(data.scores),data.comment]);
    if (!saved) return conflict(res,'Назначение недоступно, срок истёк или оценка уже отправлена');
    res.json(saved);
  });
  api.post('/:round/close',async(req,res)=>{
    if (!req.manager) return forbidden(res);
    const [round] = await query(`UPDATE evaluation_rounds SET deadline=LEAST(deadline,now())
      WHERE id=$1 AND project=$2 RETURNING ${fields}`,[req.round.id,req.project]);
    res.json(round);
  });
  api.get('/:round/results',async(req,res)=>{
    const round = req.round;
    const open = round.mode==='open';
    const partial = round.status==='active';
    if (partial && (!open || !req.manager)) return conflict(res,'Итоги доступны после закрытия раунда');
    const all = req.manager && req.query.mine!=='true';
    const showAuthors = open && req.manager;
    const rows = await query(`SELECT r.target,t.name,r.status,
      CASE WHEN r.status='submitted' THEN r.scores END AS scores,
      CASE WHEN r.status='submitted' THEN r.comment END AS comment
      ${showAuthors ? ',r.reviewer,a.name AS reviewer_name' : ''}
      FROM peer_reviews r JOIN accounts t ON t.id=r.target
      ${showAuthors ? 'JOIN accounts a ON a.id=r.reviewer' : ''}
      WHERE r.evaluation=$1 AND ($2::boolean OR r.target=$3) ORDER BY r.target`,[round.id,all,req.uid]);
    const results = summarize(round.criteria,rows,showAuthors);
    if (!partial) {
      for (const result of results) result.missed = result.assigned-result.submitted;
    }
    res.json({round:round.id,partial,criteria:round.criteria,results});
  });
  api.use((error,req,res,next)=>{
    if (error instanceof RangeError) return res.status(400).json({error:error.message});
    next(error);
  });
  api.use((req,res)=>missing(res));
}
