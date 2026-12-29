import {summarize} from './evaluation-rules.js';

const counts = `count(*)::int AS total,
  count(*) FILTER (WHERE status='todo')::int AS todo,
  count(*) FILTER (WHERE status='in_progress')::int AS in_progress,
  count(*) FILTER (WHERE status='review')::int AS review,
  count(*) FILTER (WHERE done)::int AS done,
  count(*) FILTER (WHERE NOT done AND due_date<to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD'))::int AS overdue,
  count(*) FILTER (WHERE assignee IS NULL)::int AS unassigned,
  round(100.0*count(*) FILTER (WHERE done)/nullif(count(*),0),2)::float8 AS progress`;

// Use the same scoring rules as the round view. Never load reviewers or comments.
async function history(query,req) {
  if (req.projectInfo.role==='observer') return [];
  const rounds = await query(`SELECT e.id,e.title,e.deadline,e.criteria,
      jsonb_agg(jsonb_build_object('target',r.target,'name',a.name,'status',r.status,
        'scores',CASE WHEN r.status='submitted' THEN r.scores END) ORDER BY r.target) AS rows
    FROM evaluation_rounds e JOIN peer_reviews r ON r.evaluation=e.id
    JOIN accounts a ON a.id=r.target
    WHERE e.project=$1 AND e.deadline<=now() AND ($2::boolean OR r.target=$3)
    GROUP BY e.id ORDER BY e.deadline,e.id`,[req.project,req.manager,req.uid]);
  return rounds.map(({rows,...round})=>({
    ...round,results:summarize(round.criteria,rows,false).map(({comments,...result})=>result)
  }));
}

export function registerAnalytics(router,query) {
  router.get('/:project/analytics',async(req,res)=>{
    const days = req.query.days ?? '30';
    if (typeof days!=='string' || !/^[1-9]\d{0,2}$/.test(days) || Number(days)>365)
      return res.status(400).json({error:'Выберите период от 1 до 365 дней'});
    const groups = await query(`SELECT assignee,grouping(assignee) AS overall,${counts}
      FROM shared_items WHERE project=$1 AND kind='tasks'
      GROUP BY GROUPING SETS ((),(assignee))`,[req.project]);
    const {assignee,overall,...tasks} = groups.find(g=>g.overall===1);
    const byPerson = new Map(groups.filter(g=>!g.overall).map(({assignee,overall,unassigned,...data})=>[assignee,data]));
    const people = await query(`SELECT person AS id,a.name FROM members m JOIN accounts a ON a.id=m.person
      WHERE m.project=$1 AND m.role<>'observer' ORDER BY person`,[req.project]);
    const members = people.map(person=>({...person,tasks:byPerson.get(person.id) ??
      {total:0,todo:0,in_progress:0,review:0,done:0,overdue:0,progress:null}}));
    const activity = await query(`WITH items AS (
        SELECT id,kind,created FROM shared_items WHERE project=$1 AND kind IN ('tasks','chat','documents','files')
      ), actions AS (
        SELECT h.created,'tasks' AS kind FROM team_task_history h JOIN items i ON i.id=h.task
        UNION ALL SELECT c.created,'comments' FROM team_task_comments c JOIN items i ON i.id=c.task
        UNION ALL SELECT created,kind FROM items WHERE kind<>'tasks'
      )
      SELECT to_char(created AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,kind,count(*)::int AS count
      FROM actions WHERE (created AT TIME ZONE 'UTC')::date >= (now() AT TIME ZONE 'UTC')::date-($2::int-1)
      GROUP BY day,kind ORDER BY day,kind`,[req.project,Number(days)]);
    res.json({project:req.project,days:Number(days),tasks,members,activity,rounds:await history(query,req)});
  });
}
