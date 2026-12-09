import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const referenceMigration = '20261209000400_community_player_references.sql';
const profileMigration = '20261209000500_community_player_profile_fields.sql';
const nameMigration = '20261209000600_community_player_names.sql';

test('community player merges preserve the two public histories and require a current, conflict-free admin preview', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema public,auth to anon,authenticated;`);
  const migrations = new URL('./migrations/', import.meta.url);
  for (const file of (await readdir(migrations)).filter(file => file.endsWith('.sql') && file < referenceMigration).sort()) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }

  const owner = randomUUID(), groupAdmin = randomUUID();
  await db.query("insert into auth.users values($1,'owner@test.local',now()),($2,'group@test.local',now())", [owner, groupAdmin]);
  const rpc = (name, args = [], user = owner, role = 'authenticated') => db.transaction(async tx => {
    await tx.exec(`set local role ${role}`);
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [user ?? '']);
    const { rows } = await tx.query(`select to_jsonb(public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')})) as data`, args);
    return rows[0].data;
  });

  const community = await rpc('create_community', ['Pilot community', 'Montreal']);
  const otherCommunity = await rpc('create_community', ['Different community', 'Ottawa']);
  const group = (name, communityId = community.id) => rpc('create_community_group', [communityId, name, 'America/Toronto']);
  const tuesdays = await group('Tuesdays'), fridays = await group('Fridays');
  const noPublishedMatches = await group('No published matches'), homonyms = await group('Homonyms');
  const foreign = await group('Foreign', otherCommunity.id);
  await rpc('grant_group_admin', [tuesdays.id, 'group@test.local']);

  const savePlayer = (g, name, category = 'sub') => rpc('save_group_player', [g.id, randomUUID(), name, category, null]);
  const tuesdayDiogo = await savePlayer(tuesdays, 'Diogo', 'regular');
  const fridayDiogo = await savePlayer(fridays, 'Diogo');
  const otherDiogo = await savePlayer(homonyms, 'Diogo');
  const foreignDiogo = await savePlayer(foreign, 'Diogo');
  const [kept, source] = [tuesdayDiogo.community_person_id, fridayDiogo.community_person_id];
  await rpc('import_community_players', [noPublishedMatches.id, [source], 'sub']);
  const [unpublishedPlayer] = (await rpc('get_group_registry', [noPublishedMatches.id])).players;
  await db.exec(await readFile(new URL(referenceMigration, migrations), 'utf8'));

  async function record(g, player, points, published = true) {
    const matchId = randomUUID();
    await db.query(`insert into public.matches(id,group_id,closed_at,sets_a,sets_b,snapshot,published,entry_mode,played_on,winner,player_totals_recorded)
      values($1,$2,'2026-11-04T01:00Z',3,0,'{}',$3,'summary','2026-11-03','A',true)`, [matchId, g.id, published]);
    await db.query(`insert into public.match_player_totals(match_id,group_id,player_id,player_name,team,result_team,points)
      values($1,$2,$3,$4,'A','A',$5)`, [matchId, g.id, player.id, player.name, points]);
  }

  await record(tuesdays, tuesdayDiogo, 21);
  await record(fridays, fridayDiogo, 8);
  await record(noPublishedMatches, unpublishedPlayer, 12, false);
  await record(homonyms, otherDiogo, 5);
  await record(foreign, foreignDiogo, 5);

  const profile = (g, p) => rpc('public_player_season_profile', [g.id, p.display_id, 'year:2026'], null, 'anon');
  const communityProfile = (g, playerRef, communityRef = community.display_id) =>
    rpc('public_community_player_season_profile', [communityRef, playerRef, g.display_id, 'year:2026'], null, 'anon');
  const preview = (keep = kept, from = source, user = owner) => rpc('preview_community_player_merge', [community.id, keep, from], user);
  const confirm = (data, user = owner) => rpc('confirm_community_player_merge', [community.id, data.kept_person_id, data.source_person_id, data], user);
  const search = query => rpc('search_community_player_memberships', [community.id, query]);

  assert.equal((await search(tuesdayDiogo.display_id))[0].person_id, kept);
  assert.equal((await search(fridayDiogo.id))[0].person_id, source);
  assert.ok((await search('Diogo')).every(p => p.group_id !== foreign.id));
  await assert.rejects(preview(kept, foreignDiogo.community_person_id), /must belong to this community/);
  await assert.rejects(preview(kept, source, groupAdmin), /Only community administrators/);
  await assert.rejects(rpc('search_community_player_memberships', [community.id, 'Diogo'], groupAdmin), /Only community administrators/);
  await assert.rejects(rpc('preview_community_player_merge', [community.id, kept, source], null, 'anon'), /permission denied/);

  const initial = await preview();
  assert.equal(initial.memberships.length, 3);
  assert.deepEqual(initial.conflicts, []);
  await assert.rejects(confirm(initial, groupAdmin), /Only community administrators/);

  const conflict = await savePlayer(tuesdays, 'Different registration');
  await rpc('import_community_players', [fridays.id, [conflict.community_person_id], 'sub']);
  const conflictingMembership = (await rpc('get_group_registry', [fridays.id])).players.find(p => p.community_person_id === conflict.community_person_id);
  await rpc('delete_group_player', [fridays.id, conflictingMembership.id, conflictingMembership.version]);
  const blocked = await preview(conflict.community_person_id, source);
  assert.deepEqual(blocked.conflicts, [fridays.id]);
  assert.ok(blocked.memberships.find(p => p.player_id === conflictingMembership.id).deleted_at);
  await assert.rejects(confirm(blocked), /same group/);

  await rpc('save_group_player', [fridays.id, fridayDiogo.id, 'Diogo Friday', 'sub', fridayDiogo.version]);
  await assert.rejects(confirm(initial), /Review a new preview/);
  const current = await preview();
  const beforeTuesday = await profile(tuesdays, tuesdayDiogo);
  const beforeFriday = await profile(fridays, fridayDiogo);
  assert.deepEqual(beforeTuesday.linked_groups, []);
  assert.deepEqual(beforeFriday.linked_groups, []);
  assert.equal(beforeTuesday.statistics.points, 21);
  assert.equal(beforeFriday.statistics.points, 8);
  assert.equal(beforeTuesday.community_player_ref, tuesdayDiogo.display_id);
  assert.equal(beforeFriday.community_player_ref, fridayDiogo.display_id);
  assert.deepEqual(await communityProfile(noPublishedMatches, fridayDiogo.display_id), await profile(noPublishedMatches, unpublishedPlayer));
  await assert.rejects(communityProfile(fridays, tuesdayDiogo.display_id), /Player not found/);
  await assert.rejects(communityProfile(foreign, tuesdayDiogo.display_id), /Player not found/);
  await assert.rejects(communityProfile(tuesdays, tuesdayDiogo.display_id, otherCommunity.display_id), /Player not found/);

  assert.equal((await confirm(current)).already_merged, true);
  assert.equal((await confirm(current)).already_merged, true);

  const { linked_groups: tuesdayLinks, ...afterTuesday } = await profile(tuesdays, tuesdayDiogo);
  const { linked_groups: fridayLinks, ...afterFriday } = await profile(fridays, fridayDiogo);
  assert.deepEqual(tuesdayLinks, [{ group_id: fridays.display_id, group_name: fridays.name, player_id: fridayDiogo.display_id }]);
  assert.deepEqual(fridayLinks, [{ group_id: tuesdays.display_id, group_name: tuesdays.name, player_id: tuesdayDiogo.display_id }]);
  assert.deepEqual({ ...afterTuesday, linked_groups: [] }, beforeTuesday);
  assert.equal(afterFriday.community_player_ref, tuesdayDiogo.display_id);
  assert.deepEqual({ ...afterFriday, community_player_ref: beforeFriday.community_player_ref, linked_groups: [] }, beforeFriday);
  assert.deepEqual(await communityProfile(tuesdays, tuesdayDiogo.display_id), { ...afterTuesday, linked_groups: tuesdayLinks });
  assert.deepEqual(await communityProfile(fridays, tuesdayDiogo.display_id), { ...afterFriday, linked_groups: fridayLinks });
  assert.deepEqual(await communityProfile(fridays, fridayDiogo.display_id), { ...afterFriday, linked_groups: fridayLinks });
  assert.deepEqual((await profile(homonyms, otherDiogo)).linked_groups, []);
  assert.deepEqual((await profile(foreign, foreignDiogo)).linked_groups, []);
  assert.equal((await search(fridayDiogo.display_id))[0].person_id, kept);
  const catalog = await rpc('list_community_players', [community.id, 'Diogo']);
  assert.ok(catalog.players.some(p => p.id === kept && p.groups.length === 3));
  assert.ok(!catalog.players.some(p => p.id === source));
  const emptyGroup = await group('Empty');
  await assert.rejects(rpc('import_community_players', [emptyGroup.id, [source], 'sub']), /player was merged/);
  const audit = await db.query('select * from private.community_player_merges');
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].merged_by, owner);
  assert.deepEqual(audit.rows[0].preview, current);

  await t.test('shares the most complete profile fields and preserves local values and permissions', async () => {
    const saveDetails = (group, player, sex, positions, user = owner) =>
      rpc('save_group_player_profile', [group.id, player.id, player.name, player.category, sex, positions, player.version], user);
    const getEditor = (user = owner, group = tuesdays, player = tuesdayDiogo) =>
      rpc('get_community_player_profile_for_edit', [group.id, player.id], user);
    const changeShared = (changes, expected, user = owner, group = tuesdays, player = tuesdayDiogo) =>
      rpc('save_community_player_profile_fields', [group.id, player.id, changes, expected], user);

    const tuesdayWithDetails = await saveDetails(tuesdays, tuesdayDiogo, 'male', ['MB', 'O']);
    const tuesdayConflict = await savePlayer(tuesdays, 'Conflicting profile');
    await rpc('import_community_players', [fridays.id, [tuesdayConflict.community_person_id], 'sub']);
    const fridayConflict = (await rpc('get_group_registry', [fridays.id])).players.find(p => p.name === tuesdayConflict.name);
    await saveDetails(tuesdays, tuesdayConflict, 'female', ['S']);
    await saveDetails(fridays, fridayConflict, 'other', ['MB', 'LB']);
    const tuesdayTie = await savePlayer(tuesdays, 'Equally complete profile');
    await rpc('import_community_players', [fridays.id, [tuesdayTie.community_person_id], 'sub']);
    const fridayTie = (await rpc('get_group_registry', [fridays.id])).players.find(p => p.name === tuesdayTie.name);
    await saveDetails(tuesdays, tuesdayTie, 'female', ['S']);
    await saveDetails(fridays, fridayTie, 'other', ['LB']);
    const baseline = await communityProfile(fridays, tuesdayDiogo.display_id);
    assert.deepEqual(baseline.player.preferred_positions, []);
    await db.exec(await readFile(new URL(profileMigration, migrations), 'utf8'));

    const updated = await communityProfile(fridays, tuesdayDiogo.display_id);
    assert.deepEqual(updated, {
      ...baseline,
      player: { ...baseline.player, sex: 'male', preferred_positions: ['MB', 'O'] },
    });
    const legacy = await rpc('public_player_profile', [fridays.id, fridayDiogo.display_id, 2026], null, 'anon');
    assert.deepEqual(legacy.player.preferred_positions, ['MB', 'O']);
    const fridayLocal = (await rpc('get_group_registry', [fridays.id])).players.find(p => p.id === fridayDiogo.id);
    assert.equal(fridayLocal.sex, null);
    assert.deepEqual(fridayLocal.preferred_positions, []);

    for (const [group, player] of [[tuesdays, tuesdayConflict], [fridays, fridayConflict]]) {
      const result = await profile(group, player);
      assert.equal(result.player.sex, 'other');
      assert.deepEqual(result.player.preferred_positions, ['MB', 'LB']);
    }
    const conflictEditor = await getEditor(owner, tuesdays, tuesdayConflict);
    assert.deepEqual(conflictEditor.shared, { sex: 'other', preferred_positions: ['MB', 'LB'] });
    assert.deepEqual(conflictEditor.memberships.map(p => p.preferred_positions), [['MB', 'LB'], ['S']]);
    await changeShared({ preferred_positions: ['LB'] }, conflictEditor, owner, tuesdays, tuesdayConflict);
    assert.deepEqual((await profile(tuesdays, tuesdayConflict)).player.preferred_positions, ['LB']);
    assert.equal((await profile(tuesdays, tuesdayConflict)).player.sex, 'other');
    assert.equal((await profile(fridays, fridayConflict)).player.sex, 'other');
    const winnerOfTie = await profile(fridays, fridayTie);
    assert.equal(winnerOfTie.player.sex, 'female');
    assert.deepEqual(winnerOfTie.player.preferred_positions, ['S']);

    assert.equal(await getEditor(groupAdmin), null);
    const editor = await getEditor();
    await assert.rejects(changeShared({ sex: 'other' }, editor, groupAdmin), /Only community administrators/);
    await assert.rejects(changeShared({ preferred_positions: [null] }, editor), /valid preferred positions/);
    await saveDetails(tuesdays, tuesdayWithDetails, 'male', ['S'], groupAdmin);
    assert.deepEqual((await profile(fridays, fridayDiogo)).player.preferred_positions, ['MB', 'O']);
    await assert.rejects(changeShared({ sex: null }, editor), /changed/);
    await changeShared({ sex: null, preferred_positions: [] }, await getEditor());
    for (const [group, player] of [[tuesdays, tuesdayDiogo], [fridays, fridayDiogo]]) {
      const result = await profile(group, player);
      assert.equal(result.player.sex, null);
      assert.deepEqual(result.player.preferred_positions, []);
    }

    const importedSource = await savePlayer(tuesdays, 'Profile imported into another group');
    await saveDetails(tuesdays, importedSource, 'female', ['S']);
    await rpc('import_community_players', [fridays.id, [importedSource.community_person_id], 'sub']);
    assert.deepEqual((await getEditor(owner, tuesdays, importedSource)).shared, {
      sex: 'female', preferred_positions: ['S'],
    });

    const mergeTarget = await savePlayer(tuesdays, 'Profile added by merge');
    const mergeSource = await savePlayer(fridays, 'Profile added by merge');
    await saveDetails(fridays, mergeSource, 'male', ['MB']);
    await confirm(await preview(mergeTarget.community_person_id, mergeSource.community_person_id));
    const merged = await profile(tuesdays, mergeTarget);
    assert.equal(merged.player.sex, 'male');
    assert.deepEqual(merged.player.preferred_positions, ['MB']);
  });

  await t.test('uses one community name in public profiles, current registries and imports', async () => {
    const groupPlayer = async (g, id, user = owner) =>
      (await rpc('get_group_registry', [g.id], user)).players.find(p => p.id === id);
    const shared = (user = owner) =>
      rpc('get_community_player_profile_for_edit', [tuesdays.id, tuesdayDiogo.id], user);
    const saveShared = (changes, expected, user = owner) =>
      rpc('save_community_player_profile_fields', [tuesdays.id, tuesdayDiogo.id, changes, expected], user);
    const before = await profile(fridays, fridayDiogo);
    assert.equal(before.player.name, 'Diogo Friday');
    const matchId = before.matches[0].id;
    const matchDetails = () => rpc('public_match_details', [fridays.id, matchId], null, 'anon');
    const historicalMatch = await matchDetails();
    const lineupMembers = [await groupPlayer(fridays, fridayDiogo.id)];
    for (let i = 1; i <= 11; i++) lineupMembers.push(await savePlayer(fridays, `Lineup player ${i}`));
    const lineup = {
      A: { name: 'Home', players: lineupMembers.slice(0, 6).map(({ id, name }) => ({ id, name, role: 'S' })) },
      B: { name: 'Away', players: lineupMembers.slice(6).map(({ id, name }) => ({ id, name })) },
    };
    const scheduled = await rpc('create_game_day', [fridays.id, '2026-12-12', lineup]);

    await db.exec(await readFile(new URL(nameMigration, migrations), 'utf8'));
    assert.equal((await profile(fridays, fridayDiogo)).player.name, 'Diogo');
    assert.equal((await groupPlayer(fridays, fridayDiogo.id)).name, 'Diogo');
    const original = await shared();
    assert.equal(original.shared.name, 'Diogo');
    assert.equal(await shared(groupAdmin), null);
    await assert.rejects(saveShared({ name: 'Unauthorized' }, original, groupAdmin), /Only community administrators/);
    await assert.rejects(saveShared({ name: 'Different registration' }, original), /already registered/);
    await assert.rejects(saveShared({ name: '' }, original), /Enter a player name/);
    await saveShared({ name: '  Diogo   Montreal ', sex: 'male', preferred_positions: ['O'] }, original);
    await assert.rejects(saveShared({ name: 'Stale edit' }, original), /changed/);

    for (const [g, p] of [[tuesdays, tuesdayDiogo], [fridays, fridayDiogo]]) {
      const exposed = (await profile(g, p)).player;
      const inRegistry = await groupPlayer(g, p.id);
      for (const current of [exposed, inRegistry]) {
        assert.equal(current.id, p.id);
        assert.equal(current.name, 'Diogo Montreal');
        assert.equal(current.sex, 'male');
        assert.deepEqual(current.preferred_positions, ['O']);
      }
    }
    assert.deepEqual(await matchDetails(), historicalMatch);
    assert.deepEqual((await profile(fridays, fridayDiogo)).statistics, before.statistics);
    assert.equal((await rpc('list_community_players', [community.id, 'Diogo Montreal'])).players[0].name, 'Diogo Montreal');
    const gameDay = await rpc('get_game_day', [scheduled.day.id]);
    assert.deepEqual(gameDay.lineup.A.players[0], { id: fridayDiogo.id, name: 'Diogo Montreal', role: 'S' });
    assert.deepEqual(gameDay.lineups[0].lineup, lineup);
    const court = await rpc('redeem_day_code', [scheduled.code], null, 'anon');
    assert.deepEqual(court.lineup.A.players[0], { id: fridayDiogo.id, name: 'Diogo Montreal' });
    const synced = await rpc('sync_group_player', [fridays.id, fridayDiogo.id, 'Diogo Friday']);
    assert.equal(synced.status, 'saved');
    assert.equal(synced.player.name, 'Diogo Montreal');
    const savedOfflineName = await db.query('select private.match_player($1,$2,$3,null) as player',
      [tuesdays.id, tuesdayDiogo.id, 'Diogo']);
    assert.deepEqual(savedOfflineName.rows[0].player, { id: tuesdayDiogo.id, name: 'Diogo' });

    const local = await groupPlayer(tuesdays, tuesdayDiogo.id, groupAdmin);
    await assert.rejects(rpc('save_group_player', [tuesdays.id, local.id, 'Local alias', local.category, local.version], groupAdmin), /community profile/);
    await rpc('save_group_player_profile', [tuesdays.id, local.id, local.name, 'sub', 'other', ['LB'], local.version], groupAdmin);
    assert.equal((await groupPlayer(tuesdays, local.id, groupAdmin)).category, 'sub');
    assert.equal((await groupPlayer(fridays, fridayDiogo.id)).category, before.player.category);
    assert.equal((await groupPlayer(tuesdays, local.id, groupAdmin)).sex, 'male');

    const additional = await group('Additional group');
    await rpc('import_community_players', [additional.id, [kept], 'sub']);
    const [imported] = (await rpc('get_group_registry', [additional.id])).players;
    assert.equal(imported.name, 'Diogo Montreal');
    assert.deepEqual(imported.preferred_positions, ['O']);
  });
});
