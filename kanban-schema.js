export async function migrateKanban(query) {
  await query(`ALTER TABLE shared_items
    ADD COLUMN IF NOT EXISTS status text CHECK(status IN ('todo','in_progress','review','done')),
    ADD COLUMN IF NOT EXISTS priority text CHECK(priority IN ('low','normal','high')),
    ADD COLUMN IF NOT EXISTS start_date text,
    ADD COLUMN IF NOT EXISTS due_date text,
    ADD COLUMN IF NOT EXISTS position integer,
    ADD COLUMN IF NOT EXISTS completed_at timestamptz,
    ADD COLUMN IF NOT EXISTS last_editor integer REFERENCES accounts,
    ADD COLUMN IF NOT EXISTS request_id text`);
  await query(`UPDATE shared_items SET status=CASE WHEN done THEN 'done' ELSE 'todo' END,
    priority='normal',position=id WHERE kind='tasks' AND status IS NULL`);
  await query(`CREATE INDEX IF NOT EXISTS board_order ON shared_items(project,position,id) WHERE kind='tasks'`);
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS task_request ON shared_items(project,author,request_id)
    WHERE request_id IS NOT NULL`);
  await query(`CREATE TABLE IF NOT EXISTS team_task_history(
    id serial PRIMARY KEY, task integer NOT NULL REFERENCES shared_items ON DELETE CASCADE,
    actor integer NOT NULL REFERENCES accounts, action text NOT NULL,
    details jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now())`);
  await query('CREATE INDEX IF NOT EXISTS task_timeline ON team_task_history(task,id)');
  await query(`CREATE TABLE IF NOT EXISTS team_task_comments(
    id serial PRIMARY KEY, task integer NOT NULL REFERENCES shared_items ON DELETE CASCADE,
    author integer NOT NULL REFERENCES accounts, content text NOT NULL,
    created timestamptz NOT NULL DEFAULT now())`);
  await query('CREATE INDEX IF NOT EXISTS task_comments_order ON team_task_comments(task,id)');
  await query(`CREATE TABLE IF NOT EXISTS team_task_files(
    id serial PRIMARY KEY, task integer NOT NULL REFERENCES shared_items ON DELETE CASCADE,
    author integer NOT NULL REFERENCES accounts, name text NOT NULL, data bytea NOT NULL,
    created timestamptz NOT NULL DEFAULT now())`);
  await query('CREATE INDEX IF NOT EXISTS task_attachment_order ON team_task_files(task,id)');
  await query(`CREATE TABLE IF NOT EXISTS team_task_ratings(
    task integer REFERENCES shared_items ON DELETE CASCADE, person integer REFERENCES accounts,
    stars integer NOT NULL CHECK(stars BETWEEN 1 AND 5), PRIMARY KEY(task,person))`);
  // Log the write in the same transaction, including automatic unassignment on departure.
  await query(`CREATE OR REPLACE FUNCTION record_team_task() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE changes jsonb;
    BEGIN
      SELECT jsonb_object_agg(k,jsonb_build_object('from',to_jsonb(OLD)->k,'to',to_jsonb(NEW)->k))
        INTO changes FROM unnest(ARRAY['title','content','assignee','priority','start_date','due_date','status','position']) AS keys(k)
        WHERE (to_jsonb(OLD)->k) IS DISTINCT FROM (to_jsonb(NEW)->k);
      INSERT INTO team_task_history(task,actor,action,details)
        VALUES(NEW.id,coalesce(NEW.last_editor,NEW.author),lower(TG_OP),coalesce(changes,'{}'::jsonb));
      RETURN NEW;
    END $$`);
  await query(`CREATE OR REPLACE TRIGGER team_task_change AFTER INSERT OR UPDATE OF version ON shared_items
    FOR EACH ROW WHEN (NEW.kind='tasks') EXECUTE FUNCTION record_team_task()`);
}
