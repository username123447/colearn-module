const str = {type:'string'};
const bool = {type:'boolean'};
const num = {type:'number'};
const id = {type:'integer',minimum:1};
const time = {...str,format:'date-time'};
const day = {type:['string','null'],format:'date'};
const optionalId = {...id,type:['integer','null']};
const choice = (...values)=>({...str,enum:values});
const obj = (properties={},required=[])=>({type:'object',properties,...(required.length ? {required} : {})});
const list = items=>({type:'array',items});
const ref = name=>({$ref:'#/components/schemas/'+name});
const json = (schema,example)=>({'application/json':{schema,...(example===undefined ? {} : {example})}});
const binary = {type:'string',format:'binary'};
const file = obj({id,name:str,size:num,created_at:time,type:str,dataUrl:str});
const person = obj({id,name:str,me:bool,role:choice('owner','admin','member','observer'),online:bool});
const profile = obj({name:{...str,maxLength:100},email:{...str,format:'email'},about:{...str,maxLength:1000},
  avatar:{...str,description:'Пустая строка или data URL PNG, JPEG, WebP до 5 МиБ'}},['name','email','about','avatar']);
const run = obj({insert:str,attributes:obj({bold:bool,italic:bool,underline:bool,strike:bool,size:str})},['insert']);
const note = {title:{...str,maxLength:120},annotation:{...str,maxLength:1000},content:str,formatting:list(run)};
const task = {title:str,content:str,description:str,done:bool,start_date:day,due_date:day,
  dateFrom:str,dateTo:str,files:list(file),fileIds:list(id)};
const status = choice('todo','in_progress','review','done');
const card = {title:str,content:str,assignee:optionalId,status,priority:choice('low','normal','high'),
  start_date:day,due_date:day,done:bool};
const record = {id,project:id,author:id,version:id,created:time};
const criteria = list(obj({name:str,description:str,scale:{type:'integer',enum:[5,10]},
  weight:{type:'number',exclusiveMinimum:0,maximum:100}},['name']));
const settings = {title:str,mode:choice('anonymous','open'),calculation:choice('simple','weighted'),
  deadline:time,criteria,assignments:list(obj({reviewer:id,target:id},['reviewer','target']))};
const scores = {type:'object',additionalProperties:{type:'integer',minimum:1,maximum:10}};
const geometry = {x:num,y:num,width:num,height:num,color:str,text:str,shape:choice('rectangle','ellipse','diamond','triangle')};
const kind = choice('sticky','text','markdown','latex','shape','task');
const stats = obj({total:num,todo:num,in_progress:num,review:num,done:num,overdue:num,unassigned:num,progress:{type:['number','null']}});
const schemas = {
  Error:obj({error:str,code:str}), Profile:profile, File:file, Member:person,
  Project:obj({id,title:str,owner_id:id,owner:bool,role:str}),
  Note:obj({...note,id,created_at:time,text:str,date:str,favorite:bool}),
  Task:obj({...task,id,created_at:time,favorite:bool}),
  Card:obj({...record,...card,position:num,completed_at:time,files:list(file),comments:list(obj()),rating:obj()}),
  Message:obj({...record,content:str,name:str,recipient:optionalId,read_by:list(id),file_name:str,file_size:num}),
  Document:obj({...record,title:str,content:str,favorite:bool}),
  Round:obj({id,project:id,title:str,mode:settings.mode,calculation:settings.calculation,criteria,
    manual:bool,created:time,deadline:time,status:choice('active','closed'),
    assignments:list(obj({target:id,name:str,status:str,scores,comment:str}))}),
  Results:obj({round:id,partial:bool,criteria,results:list(obj({target:id,name:str,assigned:num,submitted:num,
    missed:num,averages:list(obj()),percent:{type:['number','null']},comments:list(str),reviews:list(obj())}))}),
  Node:obj({id,project:id,author:id,version:id,kind,task:optionalId,data:obj(geometry),card:obj()}),
  Edge:obj({id,project:id,author:id,version:id,source:id,target:id,label:str}),
  Analytics:obj({project:id,days:num,tasks:stats,members:list(obj({id,name:str,tasks:stats})),
    activity:list(obj({day:str,kind:str,count:num})),rounds:list(obj())})
};
export const spec = {
  openapi:'3.1.0',
  info:{title:'SYNCLY API',version:'1.0.0',description:
    'Начните с POST /api/register или /api/login. Выберите Try it out, укажите свои данные и нажмите Execute. '+
    'Браузер автоматически отправляет cookie сессии. Проверьте вход через GET /api/profile. '+
    '**Запросы изменяют данные текущего сервера. Для экспериментов используйте тестовый проект.** '+
    'Подставляйте id и version из ответов сервера. [Скачать OpenAPI JSON](/api/openapi.json).'},
  servers:[{url:'/'}],tags:[],paths:{},
  components:{schemas,securitySchemes:{session:{type:'apiKey',in:'cookie',name:'syncly',
    description:'Войдите через POST /api/login. HttpOnly cookie устанавливает сервер.'}}},
  security:[{session:[]}]
};
const q = (name,schema,description)=>({name,in:'query',schema,description});
const view = [q('view',choice('workspace'),'Формат редактора. Без параметра используется обычный JSON API.')];
const paths = spec.paths;
const errors = {400:'Некорректные данные',401:'Войдите в аккаунт',403:'Недостаточно прав или неверный тип запроса',
  404:'Запись недоступна',409:'Конфликт данных или версии',413:'Превышен размер запроса',429:'Слишком много попыток входа'};
const group = (name,base='',description='')=>{
  spec.tags.push({name,description});
  return (method,suffix,summary,result,options={})=>{
    const path = base+suffix;
    const {body,example,query=[],code=200,upload,download,description,anonymous=false}=options;
    const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([,key])=>({
      name:key,in:'path',required:true,schema:key==='scope' ? choice('personal','team') : id
    }));
    parameters.push(...query);
    const success = {description:code===201?'Создано':code===204?'Выполнено без тела ответа':'Успешно'};
    if (code!==204) success.content = download ? {[download]:{schema:binary}} : json(result);
    const responses = {[code]:success};
    for (const error of options.errors ?? (anonymous ? [400,403,413,429] : [400,401,403,404,409])) {
      responses[error]={description:errors[error],content:json(ref('Error'))};
    }
    const op = {tags:[name],summary,parameters,responses,operationId:method+'_'+path.slice(1).replace(/[{}]/g,'').replaceAll('/','_')};
    if (description) op.description=description;
    if (anonymous) op.security=[];
    if (upload) {
      parameters.push({name:'X-File-Name',in:'header',required:true,schema:str,example:'plan.txt',
        description:'Имя файла в кодировке encodeURIComponent, до 150 символов.'});
      op.requestBody={required:true,content:{'application/octet-stream':{schema:binary}}};
      responses[413]={description:errors[413]};
    } else if (method!=='get') {
      op.requestBody={required:true,content:json(body ?? obj(),example ?? {})};
    }
    (paths[path] ??= {})[method]=op;
    return responses;
  };
};
const input = (properties,example,required=Object.keys(example))=>({body:obj(properties,required),example});
const version = input({version:id},{version:1});
const remove = {code:204};
const created = {code:201};
const upload = {...created,upload:true};
const download = {download:'application/octet-stream'};
const identifier = obj({id});
const project = '/api/projects/{project}';
const account = group('Вход и профиль');
account('get','/health','Проверить сервер и базу',obj({ok:bool}),{anonymous:true,errors:[]});
const credentials = {email:profile.properties.email,password:{...str,minLength:8,maxLength:256,format:'password'}};
const login = {email:'student@example.org',password:'Example-12345'};
account('post','/api/register','Зарегистрироваться и войти',null,{...remove,anonymous:true,errors:[400,403,409,413,429],
  ...input({name:profile.properties.name,...credentials},{name:'Студент',...login})});
account('post','/api/login','Войти',null,{...remove,anonymous:true,errors:[400,401,403,413,429],...input(credentials,login)});
account('post','/api/logout','Выйти',null,{...remove,anonymous:true,errors:[403]});
account('get','/api/profile','Прочитать профиль',ref('Profile'));
account('put','/api/profile','Обновить профиль',ref('Profile'),{body:profile,example:{name:'Студент',email:login.email,about:'',avatar:''}});

const notes = group('Заметки','/api/notes','В режиме workspace поле content принимает HTML редактора. В обычном режиме передайте текст и при необходимости formatting.');
const writeNote = {...input(note,{title:'Лекция',content:'План работы',annotation:''},['content']),query:view};
notes('get','','Список заметок',list(ref('Note')),{query:view});
notes('post','','Создать заметку',ref('Note'),{...created,...writeNote});
notes('get','/{id}','Получить заметку',ref('Note'),{query:view});
notes('put','/{id}','Изменить заметку',ref('Note'),writeNote);
notes('patch','/{id}','Изменить аннотацию',ref('Note'),{...input({annotation:str},{annotation:'К экзамену'}),query:view});
notes('delete','/{id}','Удалить заметку',ref('Note'));
notes('get','/{id}/download','Скачать Word',null,{download:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});

function attachments(api) {
  api('post','/{id}/files','Прикрепить файл до 10 МиБ',ref('File'),upload);
  api('get','/{id}/files/{file}','Скачать вложение',null,download);
  api('delete','/{id}/files/{file}','Удалить вложение',ref('File'));
}
const personal = group('Личные задачи','/api/tasks','Основные даты — start_date и due_date в формате ГГГГ-ММ-ДД. В режиме workspace доступны dateFrom, dateTo (ДД.ММ.ГГ), files и исходный fileIds.');
personal('get','','Список задач',list(ref('Task')),{query:view});
personal('get','/assigned','Мои задания во всех проектах',list(ref('Card')));
personal('get','/{id}','Задача с вложениями',ref('Task'),{query:view});
personal('post','','Создать задачу',ref('Task'),{...created,...input(task,{title:'Подготовить отчёт',done:false},['title']),query:view});
for (const method of ['put','patch']) personal(method,'/{id}','Обновить поля задачи',ref('Task'),{...input(task,{done:true},[]),query:view});
personal('delete','/{id}','Удалить задачу',ref('Task'));
attachments(personal);

const alerts = group('Уведомления и избранное','/api');
const through = input({through:id},{through:1});
alerts('get','/alerts','Последние уведомления',list(obj({id,seen:bool,event:str,title:str,project:id,created:time})));
alerts('post','/alerts/read','Отметить прочитанными до указанного id включительно',null,{...remove,...through});
alerts('get','/favorites','Список избранного',list(obj({id,kind:str,title:str,project:optionalId})));
alerts('put','/favorites/{scope}/{id}','Изменить отметку избранного',obj({favorite:bool}),input({favorite:bool},{favorite:true}));

const projects = group('Проекты и участники','/api/projects','Параметр project — id проекта. Владелец и администратор управляют участниками. Наблюдатели могут читать данные.');
const title = input({title:{...str,maxLength:100}},{title:'Учебный проект'});
const role = choice('member','observer');
const membership = obj({person:id,role:str,unassigned:num});
projects('get','','Мои проекты',list(ref('Project')));
projects('post','','Создать проект',identifier,{...created,...title});
projects('post','/join','Войти по одноразовому коду',identifier,input({code:str},{code:'Код приглашения'}));
projects('get','/{project}','Получить проект',ref('Project'));
projects('patch','/{project}','Переименовать проект',obj({id,title:str}),title);
projects('delete','/{project}','Удалить проект со всеми данными',null,{...remove,description:'Только владелец. Действие необратимо.'});
projects('get','/{project}/members','Участники проекта',list(person));
projects('patch','/{project}/members/{person}','Изменить роль',membership,input({role:choice('member','admin','observer')},{role:'member'}));
projects('delete','/{project}/members/{person}','Исключить участника',membership);
projects('post','/{project}/leave','Покинуть проект',membership);
projects('post','/{project}/transfer','Передать владение проектом',obj({id,owner_id:id}),input({person:id},{person:2}));
projects('get','/{project}/invite','Проверить срок приглашения',{oneOf:[obj({expiry:time,role}),{type:'null'}]});
projects('post','/{project}/invite','Создать приглашение на 24 часа',obj({code:str,expiry:time,role}),input({role},{role:'member'},[]));
projects('delete','/{project}/invite','Отозвать приглашение',null,remove);

const docs = group('Документы и файлы',project);
const documentFields = {title:{...str,maxLength:150},content:{...str,maxLength:40000}};
const documentExample = {title:'План',content:'Согласовать сроки'};
docs('get','/documents','Список документов',list(ref('Document')));
docs('post','/documents','Создать документ',ref('Document'),{...created,...input(documentFields,documentExample,['title'])});
docs('put','/documents/{item}','Изменить документ',ref('Document'),input({...documentFields,version:id},{...documentExample,version:1}));
docs('delete','/documents/{item}','Удалить документ',identifier,version);
docs('get','/files','Список файлов',list(ref('Document')));
docs('post','/files','Загрузить файл до 10 МиБ',identifier,upload);
docs('get','/files/{file}','Скачать файл',null,download);
docs('delete','/files/{file}','Удалить файл',identifier,version);

const message = {...str,maxLength:4000};
for (const direct of [false,true]) {
  const chat = group(direct?'Личные сообщения':'Общий чат',project+(direct?'/direct/{peer}':'/chat'),
    direct?'peer — id другого участника проекта.':'Операции с сообщениями общего чата проекта.');
  chat('get','','История сообщений',list(ref('Message')),{query:[q('before',id,'Сообщения до указанного id'),q('limit',{...id,maximum:100,default:100},'Размер страницы')]});
  chat('post','','Написать сообщение',ref('Message'),{...created,...input({content:message},{content:'Привет!'})});
  chat('post','/read','Отметить сообщения прочитанными',obj({through:id}),through);
  chat('post','/files','Отправить файл',ref('Message'),upload);
  const fileResponse = chat('get','/{item}/file','Скачать файл из сообщения',null,
    {...download,query:[q('preview',choice('1'),'Показать изображение')]});
  fileResponse[415]={description:'Предпросмотр недоступен для этого формата'};
  fileResponse[200].content['image/*']={schema:binary};
  chat('put','/{item}','Изменить своё сообщение',ref('Message'),input({version:id,content:message},{version:1,content:'Уточнение'}));
  chat('delete','/{item}','Удалить своё сообщение',identifier,version);
  if (!direct) chat('get','/unread','Непрочитанные по всем диалогам',list(obj({peer:num,unread:num})));
}
group('Модерация',project)('delete','/moderation/chat/{item}','Удалить сообщение из общего чата',identifier,version);

const board = group('Канбан',project,'При редактировании передайте текущую version. Если задача уже менялась, проверьте поле conflict в ответе.');
const columns = obj({status,title:str,total:num,mine:num,groups:list(obj({assignee:optionalId,name:str,tasks:list(ref('Card'))}))});
board('get','/kanban','Колонки и карточки по исполнителям',list(columns));
board('get','/tasks','Список задач',list(ref('Card')),{query:[q('mine',bool,'Только назначенные мне')]});
const writable = {...card,before_id:optionalId,confirm_past:bool};
const added = board('post','/tasks','Создать карточку',ref('Card'),{...created,
  ...input({...writable,request_id:str},{title:'Проверить макет',priority:'normal'},['title'])});
added[200]={description:'Задача уже создана с таким request_id',content:json(ref('Card'))};
const team = group('Командные задачи',project+'/tasks');
team('get','/{id}','Карточка, комментарии, файлы и оценка',ref('Card'));
for (const method of ['put','patch']) team(method,'/{id}','Обновить или переместить карточку',ref('Card'),
  input({...writable,version:id},{version:1,status:'in_progress'},['version']));
team('delete','/{id}','Удалить карточку',identifier,version);
team('get','/{id}/history','История изменений',list(obj({id,actor:id,action:str,details:obj(),created:time})));
const comment = obj({id,task:id,author:id,content:str,created:time});
team('get','/{id}/comments','Комментарии',list(comment));
team('post','/{id}/comments','Комментировать задачу',comment,{...created,...input({content:str},{content:'Проверено'})});
team('get','/{id}/files','Список вложений',list(file));
attachments(team);
team('put','/{id}/rating','Оценить чужую задачу на ревью или после завершения',obj({count:num,average:num,mine:num}),
  input({stars:{...id,maximum:5}},{stars:5}));

const rounds = group('Взаимное оценивание',project+'/evaluations',
  'Организатор запускает раунд минимум для двух участников. Без assignments каждый оценивает остальных. Для weighted сумма весов равна 100%.');
const deadline = '2030-12-31T18:00:00Z';
rounds('get','/defaults','Стандартные критерии',obj({criteria,mode:str,calculation:str}));
rounds('get','','История раундов',list(ref('Round')));
rounds('post','','Запустить раунд',ref('Round'),{...created,...input(settings,{deadline})});
rounds('get','/{round}','Мои назначения и черновики',ref('Round'));
rounds('put','/{round}','Перезапустить активный раунд',ref('Round'),{...created,
  ...input({...settings,confirm_reset:bool},{deadline,confirm_reset:false},['deadline']),
  description:'Сначала получите 409 reset_required. Только после подтверждения укажите confirm_reset=true. Старые оценки и черновики будут удалены, id раунда изменится.'});
rounds('put','/{round}/reviews/{target}','Сохранить черновик или отправить оценку',obj({target:id,status:str}),
  input({status:choice('draft','submitted'),scores,comment:str},{status:'draft',scores:{1:5},comment:'Хорошая работа'},['status']));
rounds('post','/{round}/close','Закрыть раунд досрочно',ref('Round'));
rounds('get','/{round}/results','Результаты оценивания',ref('Results'),{query:[q('mine',bool,'Только мои результаты')],
  description:'Анонимные результаты доступны после закрытия. В открытом раунде организатор видит предварительные оценки.'});
group('Аналитика',project)('get','/analytics','Прогресс, активность и завершённые раунды',ref('Analytics'),
  {query:[q('days',{...id,maximum:365,default:30},'Период активности в днях по UTC')]});

const canvas = group('Интерактивная доска',project+'/whiteboard','У каждого проекта одна общая доска. Для карточки задачи передайте kind=task и task с id задачи канбана.');
canvas('get','','Снимок доски',obj({nodes:list(ref('Node')),edges:list(ref('Edge'))}));
canvas('post','/nodes','Добавить объект',ref('Node'),{...created,...input({kind,...geometry,task:id},
  {kind:'sticky',x:10,y:30,text:'Идея'},['kind','x','y'])});
canvas('patch','/nodes/{id}','Переместить или изменить объект',ref('Node'),input({...geometry,version:id},{version:1,x:80},['version']));
canvas('post','/edges','Соединить объекты',ref('Edge'),{...created,...input({source:id,target:id,label:str},{source:1,target:2,label:'Далее'},['source','target'])});
canvas('patch','/edges/{id}','Изменить подпись связи',ref('Edge'),input({version:id,label:str},{version:1,label:'Затем'}));
for (const collection of ['nodes','edges']) canvas('delete','/'+collection+'/{id}',
  collection==='nodes'?'Удалить объект и его связи':'Удалить связь',obj({id,version:id}),version);
