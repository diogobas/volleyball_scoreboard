import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { baseline, migrationBatch, readMigrations } from '../scripts/production-migrations.mjs';

const first = {
  version: '29990101000100',
  name: 'first',
  sql: 'create table release_example(id integer primary key);',
};
const second = {
  version: '29990101000200',
  name: 'second',
  sql: 'insert into release_example values (1);',
};
const invalid = { ...second, sql: 'insert into missing_table values (1);' };

test('production migration history and transactional retries', async (t) => {
  const checkedIn = await readMigrations();
  const historical = checkedIn.filter(({ version }) => version <= baseline);
  for (const { sql } of checkedIn) {
    assert.doesNotMatch(sql.trim(), /^(?:--[^\n]*\n\s*)*begin\s*;|\bcommit\s*;$/i);
  }
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create schema supabase_migrations;
    create table supabase_migrations.schema_migrations(version text primary key, name text, statements text[]);`);

  const table = 'supabase_migrations.schema_migrations';
  const apply = async (...migrations) => {
    try {
      const results = await db.exec(migrationBatch([...historical, ...migrations]));
      return results.at(-2).rows.map((row) => Object.values(row)[0]);
    } catch (error) {
      await db.exec('rollback');
      throw error;
    }
  };

  await assert.rejects(apply(first), /manual baseline is unverified/);
  for (const { version } of historical)
    await db.query(`insert into ${table}(version) values ($1)`, [version]);
  assert.deepEqual(await apply(), []);

  await assert.rejects(apply(first, invalid), /missing_table/);
  assert.equal(
    (await db.query("select to_regclass('release_example') as name")).rows[0].name,
    null,
  );
  assert.deepEqual(
    (await db.query(`select version from ${table} where version > $1`, [baseline])).rows,
    [],
  );

  // A failed upload or a later frontend-only merge sees the committed versions and skips their SQL.
  assert.deepEqual(await apply(first, second), [
    `${first.version}_first`,
    `${second.version}_second`,
  ]);
  assert.deepEqual(await apply(first, second), []);
  assert.deepEqual((await db.query('select id from release_example')).rows, [{ id: 1 }]);

  await assert.rejects(apply(first, invalid), /differs from its recorded SQL/);
  await assert.rejects(apply(first), /versions absent from this commit/);
  await db.query(`delete from ${table} where version = $1`, [first.version]);
  await assert.rejects(apply(first, second), /history has gaps/);
});
