import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const baseUrl = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
const community = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_id: 'C-1', name: 'Montreal', region: 'Montreal' };
const group = { id: '11111111-1111-4111-8111-111111111111', name: 'Public navigation test', display_id: 'G-1', time_zone: 'America/Toronto', community };
const linkedGroup = { ...group, id: '11111111-1111-4111-8111-111111111112', name: 'Fridays', display_id: 'G-2' };
const defaultSeason = 'legacy:2026:fall';
const seasonOptions = [
  { id: defaultSeason, name: 'Fall 2026', kind: 'legacy' },
  { id: 'legacy:2026:summer', name: 'Summer 2026', kind: 'legacy' },
  { id: 'legacy:2025:fall', name: 'Fall 2025', kind: 'legacy' },
  { id: 'year:2026', name: 'All periods · 2026', kind: 'annual' },
];
const catalog = id => ({ selection: seasonOptions.find(item => item.id === id) ?? seasonOptions[0], options: seasonOptions });

const allMatches = Array.from({ length: 26 }, (_, i) => ({
  id: `22222222-2222-4222-8222-${String(i).padStart(12,'0')}`,
  started_at: '2025-11-07T23:00:00Z', closed_at: '2025-11-08T01:00:00Z',
  team_a_name: `Home ${i+1}`, team_b_name: 'Away', sets_a: 1, sets_b: 0, sets: [{ score_a: 25, score_b: 20 }],
}));
const players = [
  { id: '33333333-3333-4333-8333-333333333333', display_id: 'P-1', name: 'Alex', category: 'regular' },
  { id: '33333333-3333-4333-8333-333333333334', display_id: 'P-2', name: 'Marina', category: 'regular', removed: true, points: 39, matches: 3, wins: 1, days: 2, sets_played: 0, points_per_set: null, set_win_rate: null },
  { id: '33333333-3333-4333-8333-333333333335', display_id: 'P-3', name: 'Dani', category: 'regular', points: 33, matches: 2, wins: 2, days: 1, sets_played: 13, points_per_set: 33 / 13, set_win_rate: 9 / 13 },
  { id: '33333333-3333-4333-8333-333333333336', display_id: 'P-4', name: 'Bruna', category: 'sub', points: 0, matches: 1, wins: 0, days: 1, sets_played: 2, points_per_set: 0, set_win_rate: 0 },
];
const alexStats = season => {
  const participation = { matches: allMatches.length, wins: 2, days: 2, attendance_day_count: 3 };
  switch (season) {
    case 'legacy:2025:fall': return { ...participation, points: 20, sets_played: 4, points_per_set: 1.5, set_win_rate: 0.5 };
    case 'legacy:2026:summer': return { matches: 0, wins: 0, days: 0, attendance_day_count: 0, points: 0, sets_played: 0, points_per_set: null, set_win_rate: null };
    default: return { ...participation, points: 45, sets_played: 10, points_per_set: 2.5, set_win_rate: 0.8 };
  }
};
let requests = 0;
let failScorers = true;
let communityPlayerUrls = false;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  await mkdir('artifacts/public-navigation', { recursive: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(); const url = new URL(request.url());
    if (['localhost','127.0.0.1'].includes(url.hostname)) return route.continue();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const args = request.postDataJSON(); const name = url.pathname.split('/').at(-1);
    if (name === 'public_group_info') return route.fulfill({ headers, json: { id: args.p_group_ref === linkedGroup.display_id ? linkedGroup.id : group.id } });
    if (name === 'public_group_season_summary') {
      requests++;
      const matches = allMatches;
      return route.fulfill({ headers, json: { group, catalog: catalog(args.p_season_id), page: args.p_page, page_size: 25,
        match_count: matches.length, participant_count: 4, attendance_day_count: 3, point_count: 20, fallback_dates: 0,
        players: [{ ...players[0], ...alexStats(args.p_season_id) }, ...players.slice(1)],
        matches: matches.slice((args.p_page-1)*25,args.p_page*25) } });
    }
    if (name === 'public_player_season_profile' || name === 'public_community_player_season_profile') {
      const canonical = name === 'public_community_player_season_profile';
      if (canonical) assert.equal(args.p_community_ref, 'C-1');
      const identity = communityPlayerUrls ? { community_player_ref: 'P-1' } : {};
      if (args.p_group_id === linkedGroup.id || args.p_group_ref === linkedGroup.display_id) {
        assert.equal(args.p_player_ref, canonical ? 'P-1' : 'P-46');
        return route.fulfill({ headers, json: { group: linkedGroup,
          player: { id: players[1].id, display_id: 'P-46', name: 'Alex', category: 'sub', sex: 'female', preferred_positions: [], removed: false },
          ...identity,
          catalog: catalog(args.p_season_id), page: args.p_page, page_size: args.p_page_size,
          statistics: { points: 12, matches: 1, wins: 1, days: 1, attendance_day_count: 1, sets_played: 1, points_per_set: 12, set_win_rate: 1 },
          match_count: 1, matches: [{ ...allMatches[0], player_points: 12, player_teams: ['A'], player_result: 'win' }],
          linked_groups: [{ group_id: group.display_id, group_name: group.name, player_id: 'P-1' }] } });
      }
      assert.equal(args.p_player_ref, 'P-1');
      const matches = args.p_season_id === 'legacy:2026:summer' ? [] : allMatches;
      return route.fulfill({ headers, json: { group, player: { id: players[0].id, display_id: 'P-1', name: 'Alex', category: 'regular', sex: 'female', preferred_positions: ['S', 'OH'], removed: false },
        ...identity,
        catalog: catalog(args.p_season_id), page: args.p_page, page_size: args.p_page_size,
        linked_groups: [{ group_id: linkedGroup.display_id, group_name: linkedGroup.name, player_id: 'P-46' }],
        statistics: alexStats(args.p_season_id),
        match_count: matches.length, matches: matches.slice((args.p_page - 1) * args.p_page_size, args.p_page * args.p_page_size).map(match => ({ ...match, player_points: 3, player_teams: ['A'], player_result: 'win' })) } });
    }
    if (name === 'public_match_details') {
      if (args.p_match_id === allMatches[0].id && failScorers) {
        return route.fulfill({ status: 500, headers, json: { message: 'Temporary failure' } });
      }
      let sets = [
        { number: 1, team_a_name: 'Home', team_b_name: 'Away', score_a: 4, score_b: 2, errors_a: 1, errors_b: 0,
          players: [{id:'alex',name:'Alex',team:'A',position:1,points:3}, {id:'bob',name:'Bob',team:'A',position:2,points:0}, {id:'chris',name:'Chris',team:'B',position:1,points:2}] },
      ];
      if (args.p_match_id === allMatches[0].id) sets = [...sets,
        { number: 2, team_a_name: 'Home', team_b_name: 'Away', score_a: 108, score_b: 4, errors_a: 100, errors_b: 0,
          players: [{id:'alex',name:'Alex',team:'A',position:1,points:4}, {id:'dani',name:'Dani',team:'A',position:2,points:4},
            {id:'chris',name:'Chris',team:'B',position:1,points:3}, {id:'eve',name:'Eve',team:'B',position:2,points:1}] },
      ];
      if (args.p_match_id === allMatches[1].id) sets = [{ ...sets[0], score_a: 25, score_b: 0, errors_a: 25, errors_b: 0, players: [] }];
      return route.fulfill({ headers, json: { group, group_id: group.id, id: args.p_match_id,
      started_at: '2025-11-07T23:00:00Z', closed_at: '2025-11-08T01:00:00Z', team_a_name: 'Home', team_b_name: 'Away', sets_a: 1, sets_b: 0, sets } });
    }
    throw new Error(`Unexpected external request: ${name}`);
  });
  const nav = () => page.getByRole('tablist', { name: 'Group sections' });
  const selected = async label => assert.equal(await nav().getByRole('tab', { name: label, exact: true }).getAttribute('aria-selected'), 'true');
  await page.goto(`${baseUrl}/#/groups/${group.display_id}`);
  await page.getByRole('heading', { name: `Season overview · Fall 2026`, exact: true }).waitFor();
  await selected('Overview');
  assert.equal(await page.getByRole('table').count(), 0);
  assert.equal(await page.getByRole('link', { name: 'View match', exact: true }).count(), 0);
  await page.getByRole('link', { name: 'View matches', exact: true }).click();
  await page.getByRole('heading', { name: `Matches · Fall 2026`, exact: true }).waitFor(); await selected('Matches');
  const initialRequests = requests;
  const firstCard = page.locator('.MuiPaper-root').filter({ has: page.getByRole('heading', { name: 'Home 1 1 × 0 Away', exact: true }) });
  await firstCard.getByRole('button', { name: 'Retry scorers', exact: true }).waitFor();
  failScorers = false;
  await firstCard.getByRole('button', { name: 'Retry scorers', exact: true }).click();
  const firstScorers = firstCard.getByRole('list', { name: 'Top scorers for Home 1 vs Away', exact: true });
  await firstScorers.waitFor();
  assert.equal(await firstScorers.getByRole('listitem').count(), 3);
  const scorerRows = await firstScorers.getByRole('listitem').allTextContents();
  assert.match(scorerRows[0], /Alex.*7 pts/);
  assert.match(scorerRows[1], /Chris.*5 pts/);
  assert.match(scorerRows[2], /Dani.*4 pts/);
  assert.doesNotMatch(scorerRows.join(' '), /Bob|Eve|error/i);
  const secondCard = page.locator('.MuiPaper-root').filter({ has: page.getByRole('heading', { name: 'Home 2 1 × 0 Away', exact: true }) });
  await secondCard.getByText('No player points recorded.', { exact: true }).waitFor();
  const thirdScorers = page.getByRole('list', { name: 'Top scorers for Home 3 vs Away', exact: true });
  await thirdScorers.waitFor();
  assert.match((await thirdScorers.getByRole('listitem').allTextContents())[0], /Alex.*3 pts/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'artifacts/public-navigation/match-card-scorers-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const summaryBounds = await firstCard.getByRole('heading', { level: 3 }).boundingBox();
  const scorerBounds = await firstScorers.boundingBox();
  assert.ok(scorerBounds.x > summaryBounds.x + summaryBounds.width, 'Desktop scorers should occupy the right side of the card');
  const cardBounds = await firstCard.boundingBox();
  assert.ok(cardBounds.height < 240, 'Desktop match card should stay compact');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'artifacts/public-navigation/match-card-scorers-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 768, height: 1024 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await nav().getByRole('tab', { name: 'Overview', exact: true }).click();
  await page.getByRole('link', { name: 'View players', exact: true }).click();
  await page.getByRole('table', { name: `Player statistics for season Fall 2026` }).waitFor();
  const playerTable = page.getByRole('table');
  const playerRow = name => playerTable.getByRole('row').filter({
    has: page.getByRole('link', { name, exact: true }),
  });
  await playerRow('Alex').getByText('Regular', { exact: true }).waitFor();
  assert.match(await playerRow('Alex').getByRole('rowheader').textContent(), /^Alex\s*Regular$/);
  assert.match(await playerRow('Bruna').getByRole('rowheader').textContent(), /^Bruna\s*Sub$/);
  assert.match(await playerRow('Marina').getByRole('rowheader').textContent(), /^Marina\s*Regular$/);
  const pointsPerSet = playerTable.getByRole('columnheader', { name: 'Points per set', exact: true });
  const sortByPointsPerSet = pointsPerSet.getByRole('button', { name: 'Points per set' });
  const playerNames = () => playerTable.locator('tbody th a').allTextContents();
  const setAverage = name => playerRow(name).getByRole('cell').first().textContent();
  const columnLabels = ['Name', 'Points per set', 'Total points', 'Matches played', 'Match win rate', 'Set win rate'];
  assert.deepEqual(await playerTable.getByRole('columnheader').allTextContents(), columnLabels);
  assert.equal(await pointsPerSet.getAttribute('aria-sort'), 'descending');
  assert.deepEqual(await playerNames(), ['Dani', 'Alex', 'Bruna', 'Marina']);
  assert.deepEqual(await playerRow('Alex').getByRole('cell').allTextContents(), ['2.5', '45', '26', '7.7%', '80%']);
  assert.equal(await playerRow('Bruna').getByRole('cell').last().textContent(), '0%');
  assert.equal(await playerRow('Marina').getByRole('cell').last().textContent(), '—');
  await page.setViewportSize({ width: 320, height: 844 });
  await sortByPointsPerSet.focus();
  await sortByPointsPerSet.press('Enter');
  assert.equal(await pointsPerSet.getAttribute('aria-sort'), 'ascending');
  assert.deepEqual(await playerNames(), ['Bruna', 'Alex', 'Dani', 'Marina']);
  assert.equal(await setAverage('Alex'), '2.5');
  assert.equal(await setAverage('Dani'), '2.5');
  assert.equal(await setAverage('Bruna'), '0');
  assert.equal(await setAverage('Marina'), '—');
  const playerHeader = playerTable.getByRole('columnheader', { name: 'Name', exact: true });
  assert.equal(await playerHeader.getByRole('button').count(), 0);
  assert.equal(await playerHeader.getAttribute('aria-sort'), null);
  const pointsHeader = playerTable.getByRole('columnheader', { name: 'Total points', exact: true });
  const inactiveIcon = pointsHeader.locator('.MuiTableSortLabel-icon');
  assert.ok(await inactiveIcon.evaluate(icon => Number(getComputedStyle(icon).opacity) > 0));
  const columnOrders = [
    ['Total points', ['Alex', 'Marina', 'Dani', 'Bruna'], ['Bruna', 'Dani', 'Marina', 'Alex']],
    ['Matches played', ['Alex', 'Marina', 'Dani', 'Bruna'], ['Bruna', 'Dani', 'Marina', 'Alex']],
    ['Match win rate', ['Dani', 'Marina', 'Alex', 'Bruna'], ['Bruna', 'Alex', 'Marina', 'Dani']],
    ['Set win rate', ['Alex', 'Dani', 'Bruna', 'Marina'], ['Bruna', 'Dani', 'Alex', 'Marina']],
  ];
  for (const [label, firstOrder, secondOrder] of columnOrders) {
    const header = playerTable.getByRole('columnheader', { name: label, exact: true });
    const button = header.getByRole('button', { name: label, exact: true });
    await button.click();
    assert.equal(await header.getAttribute('aria-sort'), 'descending');
    assert.equal(await playerTable.locator('th[aria-sort]').count(), 1);
    assert.deepEqual(await playerNames(), firstOrder);
    await button.click();
    assert.equal(await header.getAttribute('aria-sort'), 'ascending');
    assert.deepEqual(await playerNames(), secondOrder);
  }
  await sortByPointsPerSet.click();
  assert.equal(await playerTable.evaluate(table => table.parentElement.scrollWidth > table.parentElement.clientWidth), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({path:'artifacts/public-navigation/player-rates-mobile.png',fullPage:true});
  await selected('Players'); assert.equal(requests, initialRequests);
  assert.equal(await page.getByRole('link', { name: 'View match', exact: true }).count(), 0);
  await page.getByRole('combobox', { name: 'Season', exact: true }).selectOption('legacy:2025:fall');
  await page.getByRole('table', { name: `Player statistics for season Fall 2025` }).waitFor(); await selected('Players');
  const fallAverage = await setAverage('Alex');
  const fallStatistics = await playerRow('Alex').getByRole('cell').allTextContents();
  assert.equal(fallAverage, '1.5');
  await page.getByRole('table').getByRole('link', { name: 'Alex', exact: true }).click();
  await page.getByRole('heading', { name: 'Alex', exact: true }).waitFor();
  await page.getByText('Regular', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Edit player', exact: true }).count(), 0);
  await page.getByText('Female', { exact: true }).waitFor();
  await page.getByText('Setter (S)', { exact: true }).waitFor();
  await page.getByText('Opposite Hitter (O)', { exact: true }).waitFor();
  await page.getByRole('heading', { name: `Statistics · Fall 2025`, exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Match history', exact: true }).waitFor();
  await page.getByText('2 / 3 · 66.7%', { exact: true }).waitFor();
  const profileSummary = page.getByRole('table', { name: 'Player statistics summary' });
  assert.deepEqual(await profileSummary.getByRole('columnheader').allTextContents(), columnLabels.slice(1));
  assert.equal(await profileSummary.getByRole('row').count(), 2);
  assert.deepEqual(await profileSummary.getByRole('cell').allTextContents(), fallStatistics);
  assert.equal(await profileSummary.evaluate(table => table.parentElement.scrollWidth > table.parentElement.clientWidth), true);
  const cardLabels = ['Matches', 'Wins', 'Points per match', 'Points per set', 'Attendance'];
  const profileCards = page.locator('p').filter({ hasText: /^(Matches|Wins|Points per match|Points per set|Attendance)$/ });
  assert.deepEqual(await profileCards.allTextContents(), cardLabels);
  const statistic = label => profileCards.filter({ hasText: new RegExp(`^${label}$`) }).locator('..').locator('p').last().textContent();
  assert.equal(await statistic('Matches'), '26');
  assert.equal(await statistic('Wins'), '2');
  assert.equal(await statistic('Points per match'), '0.8');
  assert.equal(await statistic('Points per set'), fallAverage);
  await page.getByRole('link', { name: 'Go to next page', exact: true }).click();
  await page.getByText('Page 2 of 6', { exact: true }).waitFor();
  await page.reload();
  await page.getByText('Page 2 of 6', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'View match', exact: true }).count(), 5);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'artifacts/public-navigation/player-profile-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'artifacts/public-navigation/player-profile-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('combobox', { name: 'Season', exact: true }).selectOption(defaultSeason);
  await page.getByRole('heading', { name: `Statistics · Fall 2026`, exact: true }).waitFor();
  await page.getByRole('combobox', { name: 'Season', exact: true }).selectOption('legacy:2026:summer');
  await page.getByRole('heading', { name: 'Statistics · Summer 2026', exact: true }).waitFor();
  await page.getByText('No recorded participation in this period.', { exact: true }).waitFor();
  assert.equal(await statistic('Points per set'), '—');
  assert.deepEqual(await profileSummary.getByRole('cell').allTextContents(), ['—', '0', '0', '—', '—']);
  await page.getByRole('combobox', { name: 'Season', exact: true }).selectOption(defaultSeason);
  await page.getByRole('heading', { name: `Statistics · Fall 2026`, exact: true }).waitFor();
  await page.getByRole('combobox', { name: 'Season', exact: true }).selectOption('legacy:2025:fall');
  await page.getByRole('heading', { name: `Statistics · Fall 2025`, exact: true }).waitFor();
  await page.getByRole('link', { name: '← Back to players', exact: true }).click();
  await page.getByRole('table', { name: `Player statistics for season Fall 2025` }).waitFor(); await selected('Players');

  await nav().getByRole('tab', { name: 'Matches', exact: true }).click();
  await page.getByRole('heading', { name: `Matches · Fall 2025`, exact: true }).waitFor(); await selected('Matches');
  assert.equal(await page.getByRole('table').count(), 0);
  await page.getByRole('link', { name: 'Go to next page', exact: true }).click();
  await page.getByText('Page 2 of 6', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'View match', exact: true }).first().click();
  await page.getByRole('heading', { name: 'Top 3', exact: true }).waitFor();
  assert.equal(await page.getByRole('link',{name:'Review in Administration',exact:true}).count(),0);
  assert.equal(await page.getByRole('progressbar',{name:'Points for Alex — Home',exact:true}).getAttribute('aria-valuetext'),'3 points');
  assert.equal(await page.getByRole('progressbar',{name:'Points for Bob — Home',exact:true}).getAttribute('aria-valuenow'),'0');
  assert.equal(await page.getByRole('progressbar',{name:'Points for Opponent’s error — Home',exact:true}).getAttribute('aria-valuetext'),'1 points');
  const podium=page.getByRole('list',{name:'Top 3 players',exact:true});
  assert.equal(await podium.getByRole('listitem').count(),2);
  assert.equal(await podium.getByText('Alex',{exact:true}).count(),1);
  await page.getByRole('button',{name:/Set 1.*Home 4 × 2 Away/}).click();
  await page.getByRole('heading',{name:'Player ranking · Set 1',exact:true}).waitFor();
  await page.screenshot({path:'artifacts/public-navigation/match-statistics-mobile.png',fullPage:true});
  await page.getByRole('link', { name: '← Back to matches', exact: true }).click();
  await page.getByText('Page 2 of 6', { exact: true }).waitFor(); await selected('Matches');
  assert.equal(await page.getByRole('combobox', { name: 'Season', exact: true }).inputValue(), 'legacy:2025:fall');
  await page.reload(); await page.getByText('Page 2 of 6', { exact: true }).waitFor(); await selected('Matches');
  await nav().getByRole('tab', { name: 'Overview', exact: true }).click();
  await page.getByRole('heading', { name: `Season overview · Fall 2025`, exact: true }).waitFor();
  await page.goBack(); await page.getByText('Page 2 of 6', { exact: true }).waitFor(); await selected('Matches');
  assert.equal(await page.getByRole('link', { name: 'View match', exact: true }).count(),5);
  await page.getByRole('combobox', { name: 'Matches per page', exact: true }).selectOption('10');
  await page.getByText('Page 1 of 3', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'View match', exact: true }).count(),10);
  await page.getByRole('link', { name: 'Go to page 3', exact: true }).click();
  await page.getByText('Page 3 of 3', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'View match', exact: true }).count(),6);
  await page.getByRole('link', { name: 'View match', exact: true }).first().click();
  await page.getByRole('link', { name: '← Back to matches', exact: true }).click();
  await page.getByText('Page 3 of 3', { exact: true }).waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Matches per page', exact: true }).inputValue(),'10');
  await page.getByRole('combobox', { name: 'Matches per page', exact: true }).selectOption('25');
  await page.getByText('Page 1 of 2', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'View match', exact: true }).count(),25);
  await page.getByRole('link', { name: 'Go to next page', exact: true }).click();
  await page.getByText('Page 2 of 2', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'View match', exact: true }).count(),1);
  await page.getByRole('combobox', { name: 'Season', exact: true }).selectOption('year:2026');
  await page.getByRole('heading', { name: 'Matches · All periods · 2026', exact: true }).waitFor();
  await page.getByText('Page 1 of 2', { exact: true }).waitFor();
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('seasonId'), 'year:2026');
  await page.reload();
  await page.getByRole('heading', { name: 'Matches · All periods · 2026', exact: true }).waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Season', exact: true }).inputValue(), 'year:2026');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'artifacts/public-navigation/matches-mobile.png', fullPage: true });

  await page.goto(`${baseUrl}/#/groups/G-1?season=2026&period=all&view=matches`);
  await page.getByRole('heading', { name: 'Matches · All periods · 2026', exact: true }).waitFor();
  await page.goto(`${baseUrl}/#/groups/G-1?season=2025&period=fall&view=matches`);
  await page.getByRole('heading', { name: 'Matches · Fall 2025', exact: true }).waitFor();
  await page.goto(`${baseUrl}/#/groups/G-1?season=2024&period=winter&view=matches`);
  await page.getByRole('heading', { name: 'Matches · Fall 2026', exact: true }).waitFor();
  assert.equal(await page.getByRole('option', { name: 'Winter 2024' }).count(), 0);

  communityPlayerUrls = true;
  await page.goto(`${baseUrl}/#/groups/G-2/players/P-46?seasonId=year%3A2026`);
  await page.waitForURL('**/#/communities/C-1/players/P-1/groups/G-2?seasonId=year%3A2026');
  await page.getByText('12 points · Win', { exact: true }).waitFor();
  await page.getByText('P-1', { exact: true }).waitFor();
  assert.equal(await page.getByText('P-46', { exact: true }).count(), 0);
  await page.getByRole('link', { name: group.name, exact: true }).click();
  await page.waitForURL('**/#/communities/C-1/players/P-1/groups/G-1?seasonId=year%3A2026');
  await page.getByText('3 points · Win', { exact: true }).first().waitFor();
  await page.getByRole('link', { name: 'Fridays', exact: true }).click();
  await page.getByText('12 points · Win', { exact: true }).waitFor();
  await page.reload();
  await page.waitForURL('**/#/communities/C-1/players/P-1/groups/G-2?seasonId=year%3A2026');
  await page.getByText('12 points · Win', { exact: true }).waitFor();

  await page.getByRole('link',{name:'Privacy policy',exact:true}).click();
  await page.getByRole('heading',{name:'Privacy Policy',exact:true}).waitFor();
  await page.getByRole('heading',{name:'6. Contact and privacy requests',exact:true}).waitFor();
  assert.ok(await page.getByRole('link',{name:'diogovvb@gmail.com',exact:true}).count());
  assert.equal(new URL(page.url()).pathname,'/privacy.html');
  assert.deepEqual(errors, []);
  console.log('PASS: per-match top scorers, error exclusion, empty ranking, retry, separate group sections, pagination, match statistics and mobile layout.');
} finally { await browser.close(); }
