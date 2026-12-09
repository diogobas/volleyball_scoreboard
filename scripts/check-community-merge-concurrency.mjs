import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const actor = randomUUID();
const docker = (args, input) => execFileSync('docker', args, {
  input,
  encoding: 'utf8',
  stdio: ['pipe', 'pipe', 'pipe'],
}).trim();
const container = docker(['run', '--detach', '--rm', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17-alpine']);
const psql = ['psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'];
const query = (sql) => docker(['exec', '-i', container, ...psql], sql);

const until = async (predicate, message, timeout = 15000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(75);
  }
  throw new Error(message);
};

function connection(applicationName) {
  const child = spawn('docker', ['exec', '-i', '-e', `PGAPPNAME=${applicationName}`, container, ...psql]);
  const output = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output.stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output.stderr += chunk; });
  const exited = new Promise((resolve) => {
    child.once('error', (error) => resolve({ code: null, error }));
    child.once('close', (code) => resolve({ code, ...output }));
  });
  return { child, output, exited };
}

const sessionSetup = `begin;
set local statement_timeout='20s';
set local idle_in_transaction_session_timeout='25s';
set local role authenticated;
set local request.jwt.claim.sub='${actor}';`;

try {
  await until(() => {
    try {
      // TCP stays closed during the container's temporary initialization server.
      docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
      return true;
    } catch {
      return false;
    }
  }, 'The PostgreSQL container did not become ready.', 60000);

  query(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    grant usage on schema public,auth to anon,authenticated;
    insert into auth.users values ('${actor}','diogovvb@gmail.com',now());`);
  const migrations = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
    query(await readFile(new URL(file, migrations), 'utf8'));
  }

  const fixture = JSON.parse(query(`set request.jwt.claim.sub='${actor}';
    do $$
    declare c uuid; g1 uuid; g2 uuid;
    begin
      select id into c from public.communities where display_id='C-1';
      g1:=(public.create_community_group(c,'Tuesdays','UTC')->>'id')::uuid;
      g2:=(public.create_community_group(c,'Fridays','UTC')->>'id')::uuid;
      perform public.save_group_player(g1,gen_random_uuid(),'Alex','regular',null);
      perform public.save_group_player(g2,gen_random_uuid(),'Alex','sub',null);
    end $$;
    select jsonb_agg(jsonb_build_object('community',g.community_id,'person',p.community_person_id)
      order by p.display_number)
    from public.players p join public.groups g on g.id=p.group_id;`));
  const [{ community, person: kept }, { person: source }] = fixture;
  const preview = query(`${sessionSetup}
    select public.preview_community_player_merge('${community}','${kept}','${source}');
    commit;`);
  assert.deepEqual(JSON.parse(preview).conflicts, []);
  const confirm = `select public.confirm_community_player_merge(
    '${community}','${kept}','${source}',$preview$${preview}$preview$::jsonb);`;

  const first = connection('community-merge-first');
  first.child.stdin.write(`${sessionSetup}\n${confirm}\n\\echo first-confirmed\n`);
  await until(() => first.output.stdout.includes('first-confirmed'), 'The first confirmation did not reach the commit barrier.');

  const second = connection('community-merge-second');
  second.child.stdin.end(`${sessionSetup}\n${confirm}\ncommit;\n`);
  await until(() => query(`select exists(
    select 1 from pg_stat_activity waiting
    join pg_stat_activity first on first.pid=any(pg_blocking_pids(waiting.pid))
    where waiting.application_name='community-merge-second' and first.application_name='community-merge-first'
  );`) === 't', 'The second confirmation did not wait on the first transaction.');

  first.child.stdin.end('commit;\n');
  const [initial, retry] = await Promise.all([first.exited, second.exited]);
  for (const result of [initial, retry]) assert.equal(result.code, 0, result.error?.message ?? result.stderr);
  const initialReceipt = JSON.parse(initial.stdout.split('\n')[0]);
  assert.equal(initialReceipt.already_merged, true);
  assert.deepEqual(JSON.parse(retry.stdout), initialReceipt);
  assert.equal(query(`select count(*) from private.community_player_merges where kept_person_id='${kept}' and source_person_id='${source}';`), '1');
  assert.equal(query(`select count(*) from public.players where community_person_id='${kept}';`), '2');
  assert.equal(query(`select count(*) from public.players where community_person_id='${source}';`), '0');
  console.log('Concurrent PostgreSQL confirmations preserve both memberships and produce one audit entry.');
} finally {
  docker(['rm', '--force', container]);
}
