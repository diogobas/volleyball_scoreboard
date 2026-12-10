import {
  Alert,
  Box,
  Button,
  Chip,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { positionLabel, sexLabel } from '../../../game/playerProfile';
import { percentage, pointAverage } from '../../../game/playerRates';
import {
  publicCommunityPlayerHref,
  publicGroupHref,
  publicPlayerHref,
} from '../../../public/routes';
import type { GroupHrefOptions, GroupRoute } from '../../../public/routeTypes';
import type * as Models from '../../../remote/models';
import { ListPagination } from '../../molecules/ListPagination';
import { SeasonFilters } from '../../molecules/SeasonFilters';
import { formatPlayerStatistic, playerStatisticsColumns } from '../../playerStatistics';
import type { AsyncAction } from '../../types';
import { MatchCard } from '../MatchCard';
import { PlayerProfileEdit } from '../PlayerProfileEdit';
export type PlayerProfileProps = {
  data: Models.SeasonPlayerProfile;
  route: Extract<GroupRoute, { kind: 'player' }>;
  loading: boolean;
  refresh: AsyncAction;
};

const resultLabels = {
  draw: 'Draw',
  win: 'Win',
  loss: 'Loss',
  mixed: 'Played for both teams · no individual win',
  unfinished: 'Unfinished · no individual win',
  training: 'Training only · no individual win',
  unassigned: 'No individual win · competitive team not assigned',
};
export const PlayerProfile = ({ data, route, loading, refresh }: PlayerProfileProps) => {
  const { player, statistics: stats, catalog } = data;
  const seasonId = catalog.selection?.id;
  const communityId = data.group.community?.display_id;
  const communityPlayerId = data.community_player_ref;
  const href = (options: GroupHrefOptions) => {
    const filters = {
      seasonId,
      pageSize: data.page_size,
      ...options,
    };
    return communityId && communityPlayerId
      ? publicCommunityPlayerHref(
          communityId,
          communityPlayerId,
          data.group.display_id ?? route.groupId,
          filters,
        )
      : publicPlayerHref(route.groupId, route.playerId, filters);
  };
  const navigate = (options: GroupHrefOptions) => {
    window.location.hash = href(options).slice(1);
  };
  return (
    <Stack spacing={3}>
      <Stack spacing={1}>
        <Typography component="h1" variant="h3" sx={{ overflowWrap: 'anywhere' }}>
          {player.name}
        </Typography>
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            {communityPlayerId ?? player.display_id}
          </Typography>
          <Chip
            size="small"
            label={player.category === 'regular' ? 'Regular' : 'Sub'}
            color={player.category === 'regular' ? 'primary' : 'warning'}
          />
          {player.removed && <Chip size="small" label="Removed from registry" variant="outlined" />}
        </Stack>
      </Stack>
      {!!data.linked_groups?.length && (
        <Stack spacing={1}>
          <Typography component="h2" variant="h6">
            Results in other groups
          </Typography>
          <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
            {data.linked_groups.map((group) => (
              <Button
                key={group.group_id}
                component="a"
                variant="outlined"
                href={
                  communityId && communityPlayerId
                    ? publicCommunityPlayerHref(communityId, communityPlayerId, group.group_id, {
                        seasonId: catalog.selection?.kind === 'annual' ? seasonId : undefined,
                      })
                    : publicPlayerHref(group.group_id, group.player_id)
                }
              >
                {group.group_name}
              </Button>
            ))}
          </Stack>
        </Stack>
      )}
      {!player.removed && (
        <PlayerProfileEdit groupId={data.group.id} playerId={player.id} onSaved={refresh} />
      )}
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="body2" color="text.secondary">
          Sex
        </Typography>
        <Typography sx={{ mb: 2 }}>{sexLabel(player.sex)}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Preferred positions
        </Typography>
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
          {player.preferred_positions.length ? (
            player.preferred_positions.map((code) => (
              <Chip key={code} label={positionLabel(code)} variant="outlined" />
            ))
          ) : (
            <Typography>Not specified</Typography>
          )}
        </Stack>
      </Paper>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 2, alignItems: 'center' }}>
        <SeasonFilters
          catalog={catalog}
          disabled={loading}
          onChange={(seasonId) => navigate({ seasonId })}
        />
        <Button disabled={loading} onClick={refresh}>
          Refresh player
        </Button>
      </Stack>
      <Box>
        <Typography component="h2" variant="h5" sx={{ mb: 2 }}>
          Statistics{catalog.selection && ` · ${catalog.selection.name}`}
        </Typography>
        <TableContainer component={Paper} variant="outlined" sx={{ mb: 2 }}>
          <Table size="small" aria-label="Player statistics summary">
            <TableHead>
              <TableRow>
                {playerStatisticsColumns.map(({ key, label, description }) => (
                  <TableCell key={key} scope="col" align="right" sx={{ whiteSpace: 'nowrap' }}>
                    <Tooltip
                      title={description}
                      describeChild
                      arrow
                      slotProps={{ popper: { popperOptions: { strategy: 'fixed' } } }}
                    >
                      <span tabIndex={0}>{label}</span>
                    </Tooltip>
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              <TableRow>
                {playerStatisticsColumns.map(({ key }) => (
                  <TableCell key={key} align="right">
                    {formatPlayerStatistic(stats, key)}
                  </TableCell>
                ))}
              </TableRow>
            </TableBody>
          </Table>
        </TableContainer>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: {
              xs: 'repeat(2, minmax(0, 1fr))',
              md: 'repeat(3, minmax(0, 1fr))',
            },
            gap: 2,
          }}
        >
          {(
            [
              [stats.matches, 'Matches'],
              [stats.wins, 'Wins'],
              [
                pointAverage(stats.matches > 0 ? stats.points / stats.matches : null),
                'Points per match',
              ],
              [formatPlayerStatistic(stats, 'points_per_set'), 'Points per set'],
              [
                stats.attendance_day_count > 0
                  ? `${stats.days} / ${stats.attendance_day_count} · ${percentage(stats.days, stats.attendance_day_count)}`
                  : '—',
                'Attendance',
              ],
            ] as const
          ).map(([value, label]) => (
            <Paper key={label} variant="outlined" sx={{ p: 2 }}>
              <Typography variant="body2" color="text.secondary">
                {label}
              </Typography>
              <Typography
                sx={{
                  fontFamily: 'Barlow Condensed, sans-serif',
                  fontWeight: 700,
                  fontSize: '1.8rem',
                  overflowWrap: 'anywhere',
                }}
              >
                {value}
              </Typography>
            </Paper>
          ))}
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
          Statistics cover this group and the selected period. Attendance counts dates with recorded
          participants. Training contributes points; individual wins follow the competitive sets.
          Matches without player records are excluded.
        </Typography>
      </Box>
      <Box>
        <Typography component="h2" variant="h5" sx={{ mb: 2 }}>
          Match history
        </Typography>
        <ListPagination
          label="Matches"
          total={data.match_count}
          page={data.page}
          pageSize={data.page_size}
          count={data.matches.length}
          disabled={loading}
          getPageHref={(page) => href({ page })}
          onPageChange={(page) => navigate({ page })}
          onPageSizeChange={(pageSize) => navigate({ pageSize })}
        />
        {!data.matches.length && (
          <Alert severity="info">
            {data.match_count
              ? 'No matches on this page.'
              : 'No recorded participation in this period.'}
            {data.match_count > 0 && (
              <Button component="a" href={href({ page: 1 })}>
                First page
              </Button>
            )}
          </Alert>
        )}
        <Stack spacing={2}>
          {data.matches.map((match) => (
            <MatchCard
              key={match.id}
              match={match}
              groupId={data.group.id}
              timeZone={data.group.time_zone}
              actions={
                <Stack spacing={1}>
                  <Typography variant="body2">
                    {match.player_points} points ·{' '}
                    {resultLabels[match.player_result as keyof typeof resultLabels]}
                  </Typography>
                  <Button
                    component="a"
                    sx={{ alignSelf: 'start' }}
                    href={publicGroupHref(route.groupId, {
                      seasonId,
                      matchId: match.id,
                    })}
                  >
                    View match
                  </Button>
                </Stack>
              }
            />
          ))}
        </Stack>
      </Box>
    </Stack>
  );
};
