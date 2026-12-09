import UnfoldMore from '@mui/icons-material/UnfoldMore';
import {
  Alert,
  Box,
  Button,
  Chip,
  Link,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import { percentage, pointAverage } from '../../../game/playerRates';
import { publicGroupHref, publicPlayerHref } from '../../../public/routes';
import type { GroupHrefOptions, GroupRoute } from '../../../public/routeTypes';
import type * as Models from '../../../remote/models';
import type { RpcClient } from '../../../remote/transport';
import { ListPagination } from '../../molecules/ListPagination';
import { SeasonFilters } from '../../molecules/SeasonFilters';
import { SectionNavigation } from '../../molecules/SectionNavigation';
import type { AsyncAction } from '../../types';
import { MatchCard } from '../MatchCard';

const sortablePlayerColumns = [
  ['points_per_set', 'Points per set'],
  ['points', 'Points'],
  ['matches', 'Matches'],
  ['wins', 'Wins'],
  ['winRate', 'Win rate'],
  ['days', 'Attendance'],
] as const;
type PlayerColumn = (typeof sortablePlayerColumns)[number][0];
type SortDirection = 'asc' | 'desc';

export type GroupSeasonProps = {
  data: Models.SeasonGroupSummary;
  route: GroupRoute;
  loading: boolean;
  refresh: AsyncAction;
  onNavigate?: (href: string) => void;
  hideNavigation?: boolean;
  client?: RpcClient;
};
export const GroupSeason = ({
  data,
  route,
  loading,
  refresh,
  onNavigate,
  hideNavigation = false,
  client,
}: GroupSeasonProps) => {
  const [sort, setSort] = useState<{ column: PlayerColumn; direction: SortDirection }>({
    column: 'points_per_set',
    direction: 'desc',
  });
  const navigate = (href: string) => {
    if (onNavigate) onNavigate(href);
    else window.location.hash = href.slice(1);
  };
  const view = route.view ?? 'overview';
  const seasonId = data.catalog.selection?.id ?? null;
  const title = data.catalog.selection?.name;
  const groupHref = (groupId: string, options: GroupHrefOptions) =>
    publicGroupHref(groupId, { seasonId, ...options });
  const attendanceDays = data.attendance_day_count;
  const hasAttendance = Number.isInteger(attendanceDays) && attendanceDays > 0;
  const sortValue = (
    player: Models.SeasonGroupSummary['players'][number],
    column: PlayerColumn,
  ) => {
    if (column === 'winRate') return player.matches > 0 ? player.wins / player.matches : null;
    if (column === 'days' && !hasAttendance) return null;
    return player[column];
  };
  const players = [...data.players].sort((a, b) => {
    const direction = sort.direction === 'asc' ? 1 : -1;
    const first = sortValue(a, sort.column);
    const second = sortValue(b, sort.column);
    if (first == null) return second == null ? 0 : 1;
    if (second == null) return -1;
    return direction * (first - second);
  });
  return (
    <Box
      onClick={
        onNavigate
          ? (event) => {
              const link =
                event.target instanceof Element
                  ? event.target.closest<HTMLAnchorElement>('a[href^="#/groups/"]')
                  : null;
              if (
                link &&
                !link.getAttribute('href')!.includes('/players/') &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.shiftKey &&
                event.button === 0
              ) {
                event.preventDefault();
                onNavigate(link.getAttribute('href')!);
              }
            }
          : undefined
      }
    >
      {!hideNavigation && (
        <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 2, mb: 2 }}>
          <SeasonFilters
            catalog={data.catalog}
            disabled={loading}
            onChange={(seasonId) =>
              navigate(groupHref(route.groupId, { seasonId, view, pageSize: route.pageSize }))
            }
          />
          <Button disabled={loading} onClick={refresh}>
            Refresh results
          </Button>
        </Stack>
      )}
      {!hideNavigation && (
        <SectionNavigation
          idPrefix="group"
          value={view}
          label="Group sections"
          sections={['overview', 'players', 'matches'].map((id) => ({
            id,
            label: id[0].toUpperCase() + id.slice(1),
            href: groupHref(route.groupId, { pageSize: route.pageSize, view: id }),
          }))}
        />
      )}
      <Box
        role={hideNavigation ? undefined : 'tabpanel'}
        id={hideNavigation ? undefined : `group-section-${view}`}
        aria-labelledby={hideNavigation ? undefined : `group-tab-${view}`}
      >
        {view === 'overview' && (
          <>
            <Typography component="h2" variant="h5" sx={{ mb: 2 }}>
              Season overview{title && ` · ${title}`}
            </Typography>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                gap: { xs: 1, sm: 2 },
                mb: 4,
              }}
            >
              {(
                [
                  [data.match_count, 'Matches', 'matches'],
                  [data.participant_count, 'Players', 'players'],
                  [data.point_count, 'Points played', null],
                ] as const
              ).map(([value, label, section]) => (
                <Paper
                  key={label}
                  variant="outlined"
                  component={section ? 'a' : 'div'}
                  href={
                    section
                      ? groupHref(route.groupId, {
                          page: route.page,
                          pageSize: route.pageSize,
                          view: section,
                        })
                      : undefined
                  }
                  aria-label={section ? `View ${label.toLowerCase()}` : undefined}
                  sx={{
                    p: { xs: 1.5, sm: 2.5 },
                    display: 'block',
                    color: 'inherit',
                    textDecoration: 'none',
                    ...(section && {
                      '&:hover': { borderColor: 'primary.main' },
                      '&:focus-visible': {
                        outline: '2px solid',
                        outlineColor: 'primary.main',
                        outlineOffset: 2,
                      },
                    }),
                  }}
                >
                  <Typography sx={{ font: '700 2.5rem/1 "Barlow Condensed", sans-serif', mb: 1 }}>
                    {value}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {label}
                  </Typography>
                </Paper>
              ))}
            </Box>
            {data.match_count > 0 ? (
              <Typography variant="body2" color="text.secondary">
                Choose Players for individual statistics or Matches to browse published results.
              </Typography>
            ) : (
              <Alert severity="info">
                {title
                  ? 'No confirmed matches in this season.'
                  : 'No confirmed matches in this group yet.'}
              </Alert>
            )}
          </>
        )}
        {view === 'players' && (
          <>
            <Typography component="h2" variant="h5" sx={{ mb: 2 }}>
              Player statistics{title && ` · ${title}`}
            </Typography>
            {data.unattributed_matches > 0 && (
              <Alert severity="info" sx={{ mb: 2 }}>
                {data.unattributed_matches} matches have set scores only and are excluded from
                individual points, attendance and wins.
              </Alert>
            )}
            <TableContainer component={Paper} variant="outlined">
              <Table
                size="small"
                aria-label={title ? `Player statistics for season ${title}` : 'Player statistics'}
                sx={{ minWidth: 740 }}
              >
                <TableHead>
                  <TableRow>
                    <TableCell>Player</TableCell>
                    {sortablePlayerColumns.map(([column, label]) => {
                      const active = sort.column === column;
                      return (
                        <TableCell
                          key={column}
                          align="right"
                          sortDirection={active ? sort.direction : false}
                        >
                          <TableSortLabel
                            active={active}
                            direction={active ? sort.direction : 'desc'}
                            IconComponent={active ? undefined : UnfoldMore}
                            onClick={() =>
                              setSort((current) => ({
                                column,
                                direction:
                                  current.column === column && current.direction === 'desc'
                                    ? 'asc'
                                    : 'desc',
                              }))
                            }
                            sx={{
                              whiteSpace: 'nowrap',
                              '& .MuiTableSortLabel-icon': { opacity: active ? 1 : 0.55 },
                            }}
                          >
                            {label}
                          </TableSortLabel>
                        </TableCell>
                      );
                    })}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {players.map((player) => (
                    <TableRow key={player.id}>
                      <TableCell
                        component="th"
                        scope="row"
                        sx={{ overflowWrap: 'anywhere', maxWidth: 240 }}
                      >
                        <Link
                          href={publicPlayerHref(route.groupId, player.display_id ?? player.id, {
                            seasonId,
                            pageSize: route.pageSize,
                          })}
                        >
                          {player.name}
                        </Link>
                        {player.category && (
                          <Chip
                            size="small"
                            label={player.category === 'regular' ? 'Regular' : 'Sub'}
                            color={player.category === 'regular' ? 'primary' : 'warning'}
                            sx={{ ml: 1 }}
                          />
                        )}
                      </TableCell>
                      <TableCell align="right">{pointAverage(player.points_per_set)}</TableCell>
                      <TableCell align="right">{player.points}</TableCell>
                      {[
                        player.matches,
                        player.wins,
                        percentage(player.wins, player.matches),
                        hasAttendance
                          ? `${player.days} / ${attendanceDays} · ${percentage(player.days, attendanceDays)}`
                          : '—',
                      ].map((value, i) => (
                        <TableCell key={i} align="right">
                          {value}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            {data.players.length === 0 && (
              <Typography sx={{ mt: 1 }}>No registered players yet.</Typography>
            )}
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: { xs: 'block', sm: 'none' }, mt: 1 }}
            >
              Swipe the table sideways to see all columns.
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              Win rate = wins ÷ matches played. Attendance = days played ÷ days with recorded
              participants in this season, counting each recorded date once. Days without player
              records are excluded. A dash means there is no basis for a percentage. Playing for
              both teams during competitive sets gives no individual win. Training team changes do
              not affect victories. Unfinished matches grant no victory.
            </Typography>
            {data.fallback_dates > 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                Older matches using their closing date: {data.fallback_dates}.
              </Typography>
            )}
          </>
        )}
        {view === 'matches' && (
          <>
            <Typography component="h2" variant="h5" sx={{ mb: 2 }}>
              Matches{title && ` · ${title}`}
            </Typography>
            {data.matches.length === 0 && (
              <Alert
                severity="info"
                action={
                  data.match_count ? (
                    <Button
                      component="a"
                      href={groupHref(route.groupId, {
                        pageSize: data.page_size,
                        view: 'matches',
                      })}
                    >
                      First page
                    </Button>
                  ) : undefined
                }
              >
                {data.match_count
                  ? 'No matches on this page.'
                  : 'No confirmed matches in this season.'}
              </Alert>
            )}
            <ListPagination
              total={data.match_count}
              page={data.page}
              pageSize={data.page_size}
              count={data.matches.length}
              label="Matches"
              getPageHref={(page) =>
                groupHref(route.groupId, {
                  page,
                  pageSize: data.page_size,
                  view: 'matches',
                })
              }
              onPageChange={(page) =>
                navigate(
                  groupHref(route.groupId, {
                    page,
                    pageSize: data.page_size,
                    view: 'matches',
                  }),
                )
              }
              onPageSizeChange={(pageSize) =>
                navigate(groupHref(route.groupId, { pageSize, view: 'matches' }))
              }
            />
            <Stack spacing={2}>
              {data.matches.map((match) => (
                <MatchCard
                  key={match.id}
                  match={match}
                  timeZone={data.group.time_zone}
                  groupId={data.group.id}
                  client={client}
                  actions={
                    <Button
                      component="a"
                      href={groupHref(route.groupId, {
                        page: data.page,
                        pageSize: data.page_size,
                        matchId: match.id,
                      })}
                    >
                      View match
                    </Button>
                  }
                />
              ))}
            </Stack>
          </>
        )}
      </Box>
    </Box>
  );
};
