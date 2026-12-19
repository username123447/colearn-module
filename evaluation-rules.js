export const defaults = [
  ['Качество работы','Насколько хорошо выполнены задачи'],
  ['Соблюдение сроков','Своевременность выполнения задач'],
  ['Командная работа','Взаимодействие и помощь коллегам'],
  ['Инициативность','Предложение идей и самостоятельность'],
  ['Ответственность','Выполнение взятых обязательств']
].map(([name,description])=>({name,description,scale:5,weight:20}));

function check(condition,message) {
  if (!condition) throw new RangeError(message);
}

function field(value,max,required=false) {
  check(typeof value==='string' && !value.includes('\0') && value.length<=max &&
    (!required || value.trim()),'Проверьте текстовые поля');
  return value.trim();
}

export function settings(body,people) {
  const {title='Взаимное оценивание',mode='anonymous',calculation='simple',
    deadline,criteria=defaults,assignments} = body;
  check(people.length>=2,'Для оценивания нужны хотя бы два участника');
  check(['anonymous','open'].includes(mode),'Выберите режим оценивания');
  check(['simple','weighted'].includes(calculation),'Выберите способ расчёта');
  check(typeof deadline==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(deadline)
    && Date.parse(deadline)>Date.now() && new Date(deadline.slice(0,10)).toISOString().slice(0,10)===deadline.slice(0,10),
    'Укажите будущий срок с часовым поясом');
  check(Array.isArray(criteria) && criteria.length>0 && criteria.length<=50,'Укажите от 1 до 50 критериев');
  const names = new Set();
  const normalized = criteria.map((criterion,index)=>{
    const {name,description='',scale=5,weight} = criterion ?? {};
    const label = field(name,120,true);
    const key = label.toLowerCase();
    check(!names.has(key),'Названия критериев должны различаться');
    names.add(key);
    check([5,10].includes(scale),'Максимум шкалы должен быть 5 или 10');
    if (calculation==='weighted') {
      check(Number.isFinite(weight) && weight>0 && weight<=100,'У каждого критерия должен быть положительный вес');
    }
    return {id:index+1,name:label,description:field(description,1000),scale,
      weight:calculation==='simple' ? 100/criteria.length : weight};
  });
  const total = normalized.reduce((sum,c)=>sum+c.weight,0);
  check(Math.abs(total-100)<1e-8,'Сумма весов должна составлять 100%');
  const manual = assignments!==undefined;
  const pairs = [];
  if (manual) {
    check(Array.isArray(assignments) && assignments.length,'Укажите назначения рецензентов');
    const ids = new Set(people);
    const seen = new Set();
    for (const pair of assignments) {
      const {reviewer,target} = pair ?? {};
      check(ids.has(reviewer) && ids.has(target) && reviewer!==target,'Выберите разных участников проекта');
      const key = reviewer+':'+target;
      check(!seen.has(key),'Повторное назначение');
      seen.add(key);
      pairs.push({reviewer,target});
    }
  }
  return {title:field(title,150,true),deadline:new Date(deadline).toISOString(),mode,calculation,
    criteria:normalized,manual,pairs};
}

export function review(body,criteria) {
  const {status,scores={},comment=''} = body;
  check(['draft','submitted'].includes(status),'Укажите draft или submitted');
  check(scores && typeof scores==='object' && !Array.isArray(scores),'Проверьте баллы');
  for (const [id,score] of Object.entries(scores)) {
    const criterion = criteria.find(c=>String(c.id)===id);
    check(criterion && Number.isInteger(score) && score>=1 && score<=criterion.scale,'Балл выходит за пределы шкалы');
  }
  check(status==='draft' || Object.keys(scores).length===criteria.length,'Оцените все критерии');
  return {status,scores,comment:field(comment,2000)};
}

const round = value=>Math.round(value*100)/100;

export function summarize(criteria,rows,open) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.target)) groups.set(row.target,{target:row.target,name:row.name,assigned:0,reviews:[]});
    const group = groups.get(row.target);
    group.assigned++;
    if (row.status==='submitted') group.reviews.push(row);
  }
  return Array.from(groups.values(),({target,name,assigned,reviews})=>{
    const submitted = reviews.length;
    let percent = 0;
    const averages = criteria.map(({id,scale,weight})=>{
      const sum = reviews.reduce((value,row)=>value+row.scores[id],0);
      const average = submitted ? sum/submitted : null;
      if (submitted) percent += average/scale*weight;
      return {id,average:submitted ? round(average) : null};
    });
    const result = {target,name,assigned,submitted,averages,percent:submitted ? round(percent) : null};
    if (open) {
      result.reviews = reviews.map(({reviewer,reviewer_name,scores,comment})=>({reviewer,reviewer_name,scores,comment}));
    } else {
      result.comments = reviews.map(row=>row.comment).filter(Boolean).sort();
    }
    return result;
  });
}
