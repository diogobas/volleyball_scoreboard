import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// The last migration on master before automated releases. Reconcile this prefix once.
export const baseline = '20261209000600';
const directory = new URL('../supabase/migrations/', import.meta.url);

function literal(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

export async function readMigrations() {
  const files = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
  const versions = new Set();
  return Promise.all(
    files.map(async (file) => {
      const match = /^(\d{14})_([a-z0-9_]+)\.sql$/.exec(file);
      if (!match || versions.has(match[1]))
        throw new Error(`Invalid or duplicate migration: ${file}`);
      const [, version, name] = match;
      versions.add(version);
      const source = await readFile(new URL(file, directory), 'utf8');
      // Keep the SQL Editor wrappers in source files. The release transaction owns the commit.
      const wrapper = /^((?:\s|--[^\n]*\n)*)begin\s*;([\s\S]*)\bcommit\s*;\s*$/i.exec(source);
      const sql = wrapper ? wrapper[1] + wrapper[2] : source;
      return { version, name, sql };
    }),
  );
}

export function migrationBatch(migrations) {
  if (!migrations.some(({ version }) => version === baseline))
    throw new Error('Missing baseline migration.');
  const entries = migrations.map(
    ({ version, name, sql }) =>
      `(${literal(version)}, ${literal(name)}, ${version > baseline ? literal(sql) : 'null'})`,
  );
  return `
begin;
set local standard_conforming_strings = on;
set local lock_timeout = '10s';
set local statement_timeout = '5min';
select pg_advisory_xact_lock(74, 1);
lock table supabase_migrations.schema_migrations in share row exclusive mode;
create temporary table release_migrations(version text primary key, name text, sql text, applied boolean default false);
insert into release_migrations(version, name, sql) values ${entries.join(',\n')};

do $release$
declare migration record;
begin
  if exists (
    select 1 from supabase_migrations.schema_migrations h
    left join release_migrations m using (version)
    where m.version is null
  ) then raise exception 'Production has migration versions absent from this commit'; end if;

  if exists (
    select 1 from release_migrations m
    left join supabase_migrations.schema_migrations h using (version)
    where h.version is null and (m.version <= '${baseline}' or m.version < (
      select max(version) from supabase_migrations.schema_migrations
    ))
  ) then raise exception 'Migration history has gaps or the manual baseline is unverified'; end if;

  if exists (
    select 1 from release_migrations m
    join supabase_migrations.schema_migrations h using (version)
    where m.version > '${baseline}' and
      (m.name is distinct from h.name or array[m.sql] is distinct from h.statements)
  ) then raise exception 'An applied automated migration differs from its recorded SQL'; end if;

  for migration in
    select m.* from release_migrations m
    left join supabase_migrations.schema_migrations h using (version)
    where h.version is null order by m.version
  loop
    raise notice 'Applying migration %_%', migration.version, migration.name;
    execute migration.sql;
    insert into supabase_migrations.schema_migrations(version, name, statements)
    values (migration.version, migration.name, array[migration.sql]);
    update release_migrations set applied = true where version = migration.version;
  end loop;
end;
$release$;
commit;
select version || '_' || name from release_migrations where applied order by version;
drop table pg_temp.release_migrations;
`;
}

async function main() {
  const url = URL.parse(process.env.SUPABASE_DB_URL);
  const api = URL.parse(process.env.VITE_SUPABASE_URL);
  if (!url || !api || !process.env.PGSSLROOTCERT) {
    throw new Error('Configure the Supabase database URL, public URL and TLS certificate.');
  }
  const [, project] = /^([a-z0-9]+)\.supabase\.co$/.exec(api.hostname) ?? [];
  const user = decodeURIComponent(url.username);
  const direct = project && url.hostname === `db.${project}.supabase.co`;
  const pooler =
    project && url.hostname.endsWith('.pooler.supabase.com') && user.endsWith(`.${project}`);
  if (
    !/^postgres(?:ql)?:$/.test(url.protocol) ||
    !(direct || pooler) ||
    (url.port && url.port !== '5432') ||
    !url.password
  ) {
    throw new Error(
      'Use the direct or session-pooler connection on port 5432 for the configured Supabase project.',
    );
  }
  const input = migrationBatch(await readMigrations());
  const result = spawnSync('psql', ['-XqAt', '--no-password', '--set=ON_ERROR_STOP=1'], {
    input,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      PGHOST: url.hostname,
      PGPORT: '5432',
      PGDATABASE: decodeURIComponent(url.pathname.slice(1)) || 'postgres',
      PGUSER: user,
      PGPASSWORD: decodeURIComponent(url.password),
      PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: process.env.PGSSLROOTCERT,
      PGCONNECT_TIMEOUT: '15',
    },
  });
  if (result.error) throw result.error;
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0)
    throw new Error('Migration transaction failed. Check history and database errors above.');
  const applied = result.stdout.trim().split('\n').filter(Boolean);
  const summary = applied.length
    ? applied.map((file) => `- \`${file}.sql\``).join('\n')
    : 'No pending migrations.';
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### Supabase migrations\n\n${summary}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
