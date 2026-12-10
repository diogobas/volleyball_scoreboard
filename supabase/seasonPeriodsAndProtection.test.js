import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createMatch, enableCourtMode, matchReducer } from '../src/game/match';
import { applyDayLineup, receivedMatchPayload } from '../src/game/gameDay';

test('season periods filter complete statistics and finalized results cannot be removed', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema public,auth to anon,authenticated; grant execute on function auth.uid() to anon,authenticated;`);
  for (const file of (await readdir(new URL('./migrations/', import.meta.url))).filter(file => file.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(`./migrations/${file}`, import.meta.url), 'utf8'));
  }
  const q = (sql, args = []) => db.query(sql, args);
  const owner = randomUUID(), outsider = randomUUID();
  for (const id of [owner, outsider]) await q('insert into auth.users values($1,$2,now())', [id, `${id}@test.local`]);
  async function rpc(name, args, user = owner, role = 'authenticated') {
    await db.exec(`begin; set local role ${role};`);
    try {
      await q("select set_config('request.jwt.claim.sub',$1,true)", [user ?? '']);
      const result = await q(`select to_jsonb(public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')})) as data`, args);
      await db.exec('commit'); return result.rows[0].data;
    } catch (error) { await db.exec('rollback'); throw error; }
  }
  const group = await rpc('create_group', ['Season test', 'America/Toronto']);
  const players = Array.from({ length: 12 }, (_, i) => ({ id: randomUUID(), name: `Person ${i}` }));
  for (const player of players) await rpc('save_group_player', [group.id, player.id, player.name, 'regular', null]);
  const summary = (period, year = 2026, page = 1) => rpc('public_group_period_summary', [group.id, year, page, period], null, 'anon');
  const list = (period, year = 2026, page = 1) => rpc('list_group_period_matches', [group.id, year, null, '', page, 5, period]);
  const dates = ['2026-01-01', '2026-02-28', '2026-03-01', '2026-05-31', '2026-06-01', '2026-08-31', '2026-09-01', '2026-11-30', '2026-12-01', '2025-11-01'];
  const bodies = [];
  for (const played_on of dates) {
    const body = { format_version: 3, id: randomUUID(), group_id: group.id, played_on, rules: 'recreational',
      team_a_name: 'Home', team_b_name: 'Away', player_totals_recorded: true, errors_a: 24, errors_b: 20,
      sets: [{ score_a: 25, score_b: 20, early_finish: false }],
      players: players.map((p, i) => ({ team: i < 6 ? 'A' : 'B', player_id: p.id, name: p.name, points: i === 0 ? 1 : 0 })) };
    await rpc('save_historical_match', [group.id, body, null, 'Register result', randomUUID()]); bodies.push(body);
  }
  await t.test('month boundaries, year and period apply equally to lists, points and attendance', async () => {
    for (const [period, count] of [['winter', 3], ['spring', 2], ['summer', 2], ['fall', 2], ['all', 9]]) {
      const data = await summary(period), matches = await list(period);
      assert.equal(data.period, period); assert.equal(data.match_count, count); assert.equal(data.point_count, count * 45);
      assert.equal(data.attendance_day_count, count); assert.equal(data.players.find(p => p.id === players[0].id).points, count);
      assert.equal(matches.total, count); assert.equal(matches.period, period);
      assert.ok(matches.matches.every(m => data.matches.some(other => other.id === m.id)));
      assert.equal(data.matches.length, count);
    }
    assert.equal((await summary('fall', 2025)).match_count, 1);
    assert.equal((await list('fall', null)).total, 3);
    const first = await list('all'), second = await list('all', 2026, 2);
    assert.equal(new Set([...first.matches, ...second.matches].map(m => m.id)).size, 9);
    assert.equal((await summary('all', 2026, 2)).point_count, 405);
    assert.equal((await summary('fall', 2027)).match_count, 0);
    await assert.rejects(summary('unknown'), /Invalid season period/);
    await assert.rejects(list('unknown'), /Invalid season period/);
    await assert.rejects(rpc('list_group_period_matches', [group.id, 2026, null, '', 1, 5, 'fall'], outsider), /Only group administrators/);
    await assert.rejects(rpc('list_group_period_matches', [group.id, 2026, null, '', 1, 5, 'fall'], null, 'anon'), /permission denied/);
  });
  await t.test('historical deletion fails while corrections stay available', async () => {
    const body = bodies[0], before = await summary('all');
    const current = await rpc('get_historical_match', [group.id, body.id]);
    await assert.rejects(rpc('delete_final_match', [group.id, body.id, current.version, 'Delete']), /Finalized matches cannot be deleted/);
    await assert.rejects(rpc('delete_final_match', [group.id, body.id, current.version, 'Delete'], outsider), /Only group administrators/);
    const updated = { ...current.payload, team_a_name: 'Corrected name' };
    await rpc('save_historical_match', [group.id, updated, current.version, 'Correct name', randomUUID()]);
    assert.equal((await rpc('public_match_details', [group.id, body.id], null, 'anon')).team_a_name, 'Corrected name');
    assert.equal((await summary('all')).point_count, before.point_count);
  });
  await t.test('day deletion cannot remove synced results; empty days can still be deleted', async () => {
    const lineup = { A: { name: 'Home', players: players.slice(0, 6) }, B: { name: 'Away', players: players.slice(6) } };
    const created = await rpc('create_game_day', [group.id, '2026-11-09', lineup]);
    const context = { ...await rpc('redeem_day_code', [created.code], null, 'anon'), code: created.code };
    let state = applyDayLineup(enableCourtMode(createMatch()), context);
    state = matchReducer(state, { type: 'point', team: 'A', playerId: 'p1', startedAt: '2026-11-09T23:00:00Z' });
    state = matchReducer(state, { type: 'closeSet' });
    const source = receivedMatchPayload({ id: randomUUID(), formatVersion: 1, closedAt: '2026-11-09T23:10:00Z', state });
    await rpc('receive_day_match', [created.code, source], null, 'anon');
    const day = await rpc('get_game_day', [created.day.id]);
    await assert.rejects(rpc('delete_game_day', [group.id, created.day.id, day.day.version, 'Delete']), /finalized matches cannot be deleted/);
    await assert.rejects(rpc('review_day_match', [source.id, 1, 'excluded', null, 'Delete', randomUUID()]), /Finalized matches cannot be deleted/);
    assert.equal((await rpc('public_match_details', [group.id, source.id], null, 'anon')).id, source.id);
    assert.equal((await rpc('get_game_day', [created.day.id])).receipts.length, 1);
    assert.equal((await q('select count(*)::int n from public.match_points where match_id=$1', [source.id])).rows[0].n, 1);
    const dayCount = (await rpc('list_game_days', [group.id])).length;
    const empty = await rpc('create_game_day', [group.id, '2026-11-10', lineup]);
    await rpc('delete_game_day', [group.id, empty.day.id, empty.day.version, 'Empty day']);
    assert.equal((await rpc('list_game_days', [group.id])).length, dayCount);
  });
  await t.test('managed seasons preserve dated history and use the same scope across public and admin reads', async () => {
    const results = (id = null, page = 1) =>
      rpc('public_group_season_summary', [group.id, id, page], null, 'anon');
    const profile = id =>
      rpc('public_player_season_profile', [group.id, players[0].id, id, 1, 5], null, 'anon');
    const register = played_on =>
      rpc('save_historical_match', [group.id, { ...bodies[0], id: randomUUID(), played_on }, null, 'Register result', randomUUID()]);
    const showAdmin = id => rpc('public_group_season_summary', [group.id, id, 1, true]);
    const create = (name, date, expected = null) => rpc('start_group_season', [group.id, name, date, expected]);
    const preview = date => rpc('preview_group_season', [group.id, date]);

    const before = await results('year:2026');
    assert.equal(before.catalog.selection.kind, 'annual');
    assert.equal((await results()).catalog.selection.id, 'legacy:2026:winter');
    assert.ok(before.catalog.options.every(season => season.latest_match));
    assert.equal((await results('legacy:2026:winter')).match_count, 3);
    await assert.rejects(rpc('public_group_season_summary', [group.id, null, 1, true], null, 'anon'), /Only group administrators/);
    await assert.rejects(rpc('preview_group_season', [group.id, '2026-11-30'], outsider), /Only group administrators/);
    await assert.rejects(rpc('start_group_season', [group.id, 'Unauthorized', '2026-11-30'], null, 'anon'), /permission denied/);

    const impact = await preview('2026-11-30');
    assert.equal(impact.match_count, 2);
    await register('2026-12-03');
    await assert.rejects(create('Club season', '2026-11-30', impact.match_count), /Review the preview again/);
    const first = await create('Club season', '2026-11-30', (await preview('2026-11-30')).match_count);
    await assert.rejects(create('Same date', '2026-11-30', 3), /after the last season start/);
    await assert.rejects(create('Older date', '2026-11-29', 3), /after the last season start/);
    assert.equal((await results()).catalog.selection.id, first.id);
    assert.equal((await results('legacy:2026:winter')).match_count, 2);
    assert.equal((await results('legacy:2026:spring')).match_count, 2);
    assert.equal((await results('legacy:2024:winter')).catalog.selection.id, first.id);
    const yearly = await results('year:2026', 2);
    assert.equal(yearly.match_count, before.match_count + 1);
    assert.equal(yearly.point_count, before.point_count + 45);
    assert.equal(yearly.matches.length, 0);

    const next = await create('Next season', '2027-01-01', (await preview('2027-01-01')).match_count);
    assert.equal((await showAdmin(next.id)).match_count, 0);
    assert.equal((await showAdmin(next.id)).catalog.selection.id, next.id);
    assert.equal((await showAdmin(null)).catalog.selection.id, first.id);
    assert.equal((await results(next.id)).catalog.selection.id, first.id);
    assert.ok(!(await results()).catalog.options.some(item => item.id === next.id));
    const lateResult = await register('2026-11-29');
    const inNext = await register('2027-01-01');
    const midnight = randomUUID();
    await q("insert into public.matches(id,group_id,started_at,closed_at,sets_a,sets_b,snapshot,published) values($1,$2,'2027-01-01T02:00:00Z','2027-01-01T03:00:00Z',1,0,'{}',true)", [midnight, group.id]);
    const active = await results(first.id);
    assert.equal(active.match_count, 4);
    assert.ok(active.matches.some(match => match.id === midnight && match.played_date === '2026-12-31'));
    assert.ok(!active.matches.some(match => match.id === lateResult.id));
    assert.equal((await results('legacy:2026:fall')).match_count, 3);
    assert.equal((await results(next.id)).matches[0].id, inNext.id);
    assert.equal((await results('year:2027')).match_count, 1);
    assert.equal((await profile(first.id)).statistics.points, 3);
    assert.equal((await profile(first.id)).match_count, 3);
    const list = await rpc('list_group_season_matches', [group.id, first.id, 'Person 0', 1, 5]);
    assert.equal(list.total, 3);
    assert.equal(list.catalog.selection.id, first.id);
    await assert.rejects(rpc('list_group_season_matches', [group.id, first.id], outsider), /Only group administrators/);
    const otherGroup = await rpc('create_group', ['Empty group', 'UTC'], outsider);
    const empty = await rpc('public_group_season_summary', [otherGroup.id, first.id, 1], null, 'anon');
    assert.deepEqual(empty.catalog, { selection: null, options: [] });
    assert.equal(empty.match_count, 0);

    const getSeason = id => rpc('get_group_season', [group.id, id]);
    const previewEdit = (date, version) =>
      rpc('preview_group_season_edit', [group.id, first.id, date, version]);
    const update = (name, date, version, expected = null) =>
      rpc('update_group_season', [group.id, first.id, name, date, version, expected]);
    assert.deepEqual(await getSeason(first.id), {
      id: first.id, name: 'Club season', starts_on: '2026-11-30', ends_on: null, version: 1,
    });
    await assert.rejects(rpc('get_group_season', [group.id, first.id], null, 'anon'), /permission denied/);
    await assert.rejects(rpc('get_group_season', [otherGroup.id, first.id], outsider), /Season not found in this group/);
    await assert.rejects(
      rpc('update_group_season', [group.id, first.id, 'Unauthorized', '2026-11-30', 1], outsider),
      /Only group administrators/
    );
    assert.deepEqual(await update('Renamed season', '2026-11-30', 1), { id: first.id });
    assert.equal((await getSeason(first.id)).version, 2);
    assert.equal((await results(first.id)).catalog.selection.name, 'Renamed season');
    assert.equal((await results(first.id)).match_count, 4);
    await assert.rejects(previewEdit('2026-12-02', 1), /This season changed/);
    await assert.rejects(previewEdit('2027-01-01', 2), /already starts on this date/);
    assert.equal((await previewEdit('2027-01-02', 2)).match_count, 4);
    const editImpact = await previewEdit('2026-12-02', 2);
    assert.deepEqual(editImpact, { match_count: 2 });
    await assert.rejects(update('Renamed season', '2026-12-02', 2), /needs confirmation/);
    await register('2026-12-01');
    await assert.rejects(update('Renamed season', '2026-12-02', 2, editImpact.match_count), /Review the preview again/);
    const annualBeforeEdit = await results('year:2026');
    assert.deepEqual(await update('Renamed season', '2026-12-02', 2, 3), { id: first.id });
    assert.equal((await getSeason(first.id)).starts_on, '2026-12-02');
    assert.equal((await getSeason(first.id)).version, 3);
    assert.equal((await results(first.id)).match_count, 2);
    assert.equal((await results('legacy:2026:winter')).match_count, 4);
    assert.equal((await results('year:2026')).match_count, annualBeforeEdit.match_count);
    assert.equal((await results('year:2026')).point_count, annualBeforeEdit.point_count);

    const previewWindow = end => rpc('preview_group_season_edit', [group.id, first.id, '2026-12-02', 3, end]);
    const updateWindow = (end, version, expected) =>
      rpc('update_group_season', [group.id, first.id, 'Renamed season', '2026-12-02', version, expected, end]);
    await assert.rejects(previewWindow('2026-12-01'), /on or after the start date/);
    await assert.rejects(previewWindow('2027-01-01'), /overlap another season/);
    assert.deepEqual(await previewWindow('2026-12-03'), { match_count: 1 });
    await assert.rejects(updateWindow('2026-12-03', 3, null), /needs confirmation/);
    await updateWindow('2026-12-03', 3, 1);
    assert.equal((await getSeason(first.id)).ends_on, '2026-12-03');
    assert.deepEqual((await results(first.id)).matches.map(match => match.played_date), ['2026-12-03']);
    assert.ok((await results('legacy:2026:winter')).matches.some(match => match.id === midnight));
    await assert.rejects(
      rpc('preview_group_season_edit', [group.id, next.id, '2026-12-03', 1, null]),
      /overlap another season/
    );
    await update('Same window', '2026-12-02', 4);
    assert.equal((await getSeason(first.id)).ends_on, '2026-12-03');
    await updateWindow(null, 5, 1);
    assert.equal((await results(first.id)).match_count, 2);

    const exactDay = await register('2027-02-01');
    const afterEnd = await register('2027-02-02');
    const boundedPreview = await rpc('preview_group_season', [group.id, '2027-02-01', '2027-02-01']);
    assert.equal(boundedPreview.match_count, 1);
    const bounded = await rpc('start_group_season', [group.id, 'One day', '2027-02-01', 1, '2027-02-01']);
    assert.equal((await getSeason(bounded.id)).ends_on, '2027-02-01');
    assert.deepEqual((await results(bounded.id)).matches.map(match => match.id), [exactDay.id]);
    assert.ok((await results('legacy:2027:winter')).matches.some(match => match.id === afterEnd.id));
    assert.equal((await results(next.id)).match_count, 1);
    assert.equal((await results('year:2027')).match_count, 3);
  });

  await t.test('set statistics use published set lineups and remain consistent across pages', async () => {
    const seasonId = 'year:2025';
    const scorer = players[0];
    const reserve = await rpc('save_group_player', [group.id, randomUUID(), 'Set reserve', 'regular', null]);
    const other = { id: reserve.id, name: reserve.name };
    const teams = { team_a_name: 'Home', team_b_name: 'Away' };
    const rosters = { A: players.slice(0, 6), B: players.slice(6) };
    const swapped = {
      A: [rosters.B[0], ...rosters.A.slice(1)],
      B: [rosters.A[0], ...rosters.B.slice(1)],
    };
    const withReserve = { ...rosters, A: [other, ...rosters.A.slice(1)] };
    const point = player => ({ team: 'A', player_id: player.id, player_name: player.name, is_opponent_error: false });
    const error = { team: 'A', player_id: null, player_name: null, is_opponent_error: true };
    const awayError = { ...error, team: 'B' };
    const body = {
      ...teams, format_version: 1, id: randomUUID(), group_id: group.id,
      started_at: '2025-09-01T22:00:00Z', closed_at: '2025-09-01T23:00:00Z',
      sets: [
        { ...teams, rosters, score_a: 4, score_b: 0, points: [point(scorer), point(scorer), point(scorer), error] },
        { ...teams, rosters: swapped, score_a: 1, score_b: 0, points: [error] },
        { ...teams, rosters, score_a: 1, score_b: 1, points: [error, awayError] },
        { ...teams, rosters: withReserve, score_a: 1, score_b: 0, points: [point(other)] },
        { ...teams, rosters: withReserve, score_a: 1, score_b: 2, points: [point(other), awayError, awayError] },
      ],
    };
    await rpc('submit_match', [body]);
    const unpublished = randomUUID();
    await rpc('submit_match', [{ ...body, id: unpublished }]);
    await q('update public.matches set published = false where id = $1', [unpublished]);

    // A roster saved for an unplayed set must not increase the denominator.
    await q('insert into public.match_sets values ($1, $2, 6, 0, 0)', [body.id, group.id]);
    await q("insert into public.set_players values ($1, $2, 6, 'A', 1, $3, $4)", [body.id, group.id, scorer.id, scorer.name]);

    const historical = bodies.at(-1);
    for (let i = 0; i < 24; i++) {
      await rpc('save_historical_match', [group.id, { ...historical, id: randomUUID() }, null, 'Register result', randomUUID()]);
    }
    const summary = (page, season = seasonId) =>
      rpc('public_group_season_summary', [group.id, season, page], null, 'anon');
    const profile = (id, page, season = seasonId) =>
      rpc('public_player_season_profile', [group.id, id, season, page, 5], null, 'anon');
    const row = (data, id) => data.players.find(player => player.id === id);
    const metrics = ({ points, sets_played, points_per_set, set_win_rate }) =>
      ({ points, sets_played, points_per_set, set_win_rate });

    const first = await summary(1), second = await summary(2);
    assert.equal(first.match_count, 26);
    assert.equal(first.matches.length, 25);
    assert.deepEqual(second.matches.map(match => match.id), [body.id]);
    assert.deepEqual(first.players, second.players);

    const scorerMetrics = { points: 28, sets_played: 3, points_per_set: 1, set_win_rate: 0.5 };
    const zeroMetrics = { points: 0, sets_played: 5, points_per_set: 0, set_win_rate: 1 };
    assert.deepEqual(metrics(row(first, scorer.id)), scorerMetrics);
    assert.deepEqual(metrics(row(first, players[1].id)), zeroMetrics);
    assert.deepEqual(metrics(row(first, other.id)), { points: 2, sets_played: 2, points_per_set: 1, set_win_rate: 1 });
    assert.equal(row(first, players[7].id).set_win_rate, 0);

    const firstProfile = await profile(scorer.id, 1), lastProfile = await profile(scorer.id, 6);
    assert.equal(firstProfile.match_count, 26);
    assert.deepEqual(lastProfile.matches.map(match => match.id), [body.id]);
    assert.deepEqual(firstProfile.statistics, lastProfile.statistics);
    assert.deepEqual(metrics(lastProfile.statistics), scorerMetrics);
    assert.deepEqual(metrics((await profile(players[1].id, 1)).statistics), zeroMetrics);

    const historicalSeason = 'legacy:2026:spring';
    const historicalMetrics = { points: 2, sets_played: 0, points_per_set: null, set_win_rate: null };
    assert.deepEqual(metrics(row(await summary(1, historicalSeason), scorer.id)), historicalMetrics);
    assert.deepEqual(metrics((await profile(scorer.id, 1, historicalSeason)).statistics), historicalMetrics);
    await rpc('delete_group_player', [group.id, other.id, reserve.version]);
    const removed = await profile(other.id, 1, historicalSeason);
    assert.equal(removed.player.removed, true);
    assert.deepEqual(metrics(removed.statistics), { ...historicalMetrics, points: 0 });
  });
});
