import {registerSwagger} from './swagger.js';
import {assignedTasks} from './kanban.js';
import {createServer} from 'node:http';
import {realtime} from './realtime.js';
import {registerTasks} from './tasks.js';
import {registerNotes} from './notes.js';
import {activity} from './activity.js';
import {teams} from './teams.js';
import express from 'express';
import {rateLimit} from 'express-rate-limit';
import {randomBytes, scrypt, timingSafeEqual, createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import pg from 'pg';
import {PGlite} from '@electric-sql/pglite';

const db = process.env.DATABASE_URL
  ? new pg.Pool({connectionString: process.env.DATABASE_URL})
  : new PGlite(process.env.DATA_DIR || '.data');
const query = async (sql, params = []) => (await db.query(sql, params)).rows;
await query(`CREATE TABLE IF NOT EXISTS accounts (
  id serial PRIMARY KEY, name text NOT NULL, email text UNIQUE NOT NULL,
  password_hash text NOT NULL, about text DEFAULT '', avatar text DEFAULT ''
)`);
await query(`CREATE TABLE IF NOT EXISTS sessions (
  digest text PRIMARY KEY, account_id integer REFERENCES accounts ON DELETE CASCADE,
  expires timestamptz NOT NULL
)`);
await query('CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires)');
await query(`CREATE TABLE IF NOT EXISTS entries (
  id serial PRIMARY KEY, account_id integer NOT NULL REFERENCES accounts ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('notes','tasks')), content text NOT NULL,
  done boolean NOT NULL DEFAULT false
)`);

await query(`ALTER TABLE entries
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS annotation text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS created_at timestamptz,
  ADD COLUMN IF NOT EXISTS formatting jsonb`);
await query('ALTER TABLE entries ALTER COLUMN created_at SET DEFAULT now()');

const app = express();
app.disable('x-powered-by');
const hash = token => createHash('sha256').update(token).digest('hex');
const derive = promisify(scrypt);
const cookie = {httpOnly:true, sameSite:'lax', secure:process.env.NODE_ENV === 'production', path:'/'};
const fail = (res, code, error) => res.status(code).json({error});
const text = value => typeof value === 'string' ? value.trim() : '';
const emailOk = email => email.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
const publicFields = 'name,email,about,avatar';

app.use((req,res,next) => {
  res.set('X-Content-Type-Options','nosniff');
  res.set('Content-Security-Policy', "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'");
  next();
});
registerSwagger(app);
app.get('/health',async(req,res)=>{await query('SELECT 1');res.json({ok:true})});
function sessionDigest(header) {
  return hash(header?.match(/(?:^|; *)syncly=([a-f0-9]{64})(?:;|$)/)?.[1] || '');
}
async function findSession(digest) {
  const [session] = await query('SELECT account_id,expires FROM sessions WHERE digest=$1 AND expires>now()',[digest]);
  return session;
}
const server = createServer(app);
const events = realtime(server,query,sessionDigest,findSession);
app.use('/api', (req,res,next) => {
  res.set('Cache-Control','no-store');
  const upload = req.method==='POST' && /^\/(?:tasks\/\d+|projects\/\d+(?:\/chat|\/(?:direct|tasks)\/\d+)?)\/files$/.test(req.path)
    && req.is('application/octet-stream') && req.get('X-File-Name');
  if (req.method !== 'GET' && ((!upload && !req.is('application/json')) || req.get('Sec-Fetch-Site') === 'cross-site'))
    return fail(res,403,'Запрос отклонён');
  req.digest = sessionDigest(req.headers.cookie);
  next();
});
const limit = rateLimit({windowMs:600000,limit:30,message:{error:'Слишком много попыток. Попробуйте позже.'}});
app.post(['/api/register','/api/login'], limit, express.json({limit:'4kb'}), async (req,res) => {
  const email = text(req.body?.email).toLowerCase();
  const name = text(req.body?.name);
  const password = req.body?.password;
  if (!emailOk(email) || typeof password !== 'string' || password.length < 8 || password.length > 256)
    return fail(res,400,'Укажите почту и пароль от 8 до 256 символов');
  let id;
  if (req.path === '/api/register') {
    if (!name || name.length > 100) return fail(res,400,'Укажите имя до 100 символов');
    const salt = randomBytes(16).toString('hex');
    const key = await derive(password,salt,64);
    [{id}] = await query('INSERT INTO accounts(name,email,password_hash) VALUES($1,$2,$3) RETURNING id',
      [name,email,salt+':'+key.toString('hex')]);
  } else {
    const [user] = await query('SELECT id,password_hash FROM accounts WHERE email=$1',[email]);
    const [salt,expected] = (user?.password_hash || 'dummy:').split(':');
    const key = await derive(password,salt,64);
    if (!user || !timingSafeEqual(key,Buffer.from(expected,'hex')))
      return fail(res,401,'Неверная почта или пароль');
    id = user.id;
  }
  const token = randomBytes(32).toString('hex');
  await query('DELETE FROM sessions WHERE expires<=now() OR digest=$1',[req.digest]);
  events.revoke(req.digest);
  await query("INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')",[hash(token),id]);
  res.cookie('syncly',token,{...cookie,maxAge:604800000}).sendStatus(204);
});
app.post('/api/logout', async(req,res) => {
  await query('DELETE FROM sessions WHERE digest=$1',[req.digest]);
  events.revoke(req.digest);
  res.clearCookie('syncly',cookie).sendStatus(204);
});
app.use('/api', async(req,res,next) => {
  const session = await findSession(req.digest);
  if (!session) return fail(res,401,'Войдите в аккаунт');
  req.uid = session.account_id;
  next();
});
app.get('/api/profile',async(req,res) => {
  res.json((await query('SELECT '+publicFields+' FROM accounts WHERE id=$1',[req.uid]))[0]);
});
function validAvatar(value) {
  if (value === '') return true;
  if (typeof value !== 'string') return false;
  const mime = value.match(/^data:image\/(png|jpeg|webp);base64,/)?.[1];
  if (!mime) return false;
  const bytes = Buffer.from(value.split(',')[1],'base64');
  if (bytes.length > 5242880) return false;
  const magic = {png:'89504e470d0a1a0a',jpeg:'ffd8ff',webp:'52494646'};
  return bytes.subarray(0,8).toString('hex').startsWith(magic[mime])
    && (mime !== 'webp' || bytes.toString('ascii',8,12) === 'WEBP');
}
app.put('/api/profile',express.json({limit:'7mb'}),async(req,res) => {
  const {name,email,about,avatar} = req.body || {};
  if (!text(name) || name.length>100 || !emailOk(text(email)) || typeof about !== 'string'
      || about.length>1000 || !validAvatar(avatar)) return fail(res,400,'Проверьте поля профиля и формат фото');
  res.json((await query('UPDATE accounts SET name=$1,email=$2,about=$3,avatar=$4 WHERE id=$5 RETURNING '+publicFields,
    [name.trim(),email.trim().toLowerCase(),about.trim(),avatar,req.uid]))[0]);
});
app.use('/api/projects',await teams(query,events));
await activity(app,query,events);
registerNotes(app,query);
app.get('/api/tasks/assigned',assignedTasks(query));
await registerTasks(app,query);
for (const dir of ['js','css','img','pages','components']) app.use('/'+dir,express.static(resolve(dir)));
app.get(['/','/index.html'],(req,res)=>res.sendFile(resolve('index.html')));
app.use((err,req,res,next) => {
  if (err.code==='23505') return fail(res,409,'Почта уже занята');
  if (err.status===413 || err.status===400) return fail(res,err.status,'Проверьте размер и формат данных');
  console.error(err.code || err.name);
  fail(res,500,'Ошибка сервера');
});
async function shutdown() {
  const timeout = setTimeout(()=>process.exit(1),10000);
  timeout.unref();
  try {
    await events.close();
    if (db instanceof pg.Pool) await db.end();
    else await db.close();
  } catch (error) {
    console.error(error.code || error.name);
    process.exitCode = 1;
  }
}
process.once('SIGTERM',shutdown);
process.once('SIGINT',shutdown);
const port = Number(process.env.PORT || 3000);
server.listen(port,process.env.BIND_ADDRESS || '127.0.0.1',function(){console.log('http://127.0.0.1:'+this.address().port)});
