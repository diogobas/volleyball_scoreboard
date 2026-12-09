import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../../../game/errors';
import { mapTeams } from '../../../game/teamMap';
import { dayRpc } from '../../../remote/gameDays';
import type * as Models from '../../../remote/models';
import type { RpcResults } from '../../../remote/transport';
import { SectionNavigation } from '../../molecules/SectionNavigation';
import type { AsyncAction } from '../../types';
import { DayLineupEditor } from '../DayLineupEditor';
import { GameDayList } from '../GameDayList';
import { MatchManager } from '../MatchManager';
import { PlayerRegistry } from '../PlayerRegistry';
export type GameDayAdministrationProps = {
  client: SupabaseClient;
  group: Models.Group;
  view?: string;
  onRegistryChanged?: AsyncAction;
};

const emptyLineup = (): Models.DayLineup => ({
  A: { name: 'Team 1', players: Array(6).fill(null) },
  B: { name: 'Team 2', players: Array(6).fill(null) },
});
const playerNames = new Intl.Collator('pt', { numeric: true });
const todayIn = (zone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

export const GameDayAdministration = ({
  client,
  group,
  view = 'days',
  onRegistryChanged,
}: GameDayAdministrationProps) => {
  const [creating, setCreating] = useState(false);
  const [dayView, setDayView] = useState('inbox');
  const [editDate, setEditDate] = useState('');
  const [deleting, setDeleting] = useState<Models.GameDay | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [players, setPlayers] = useState<Models.RegisteredPlayer[]>([]);
  const [days, setDays] = useState<Models.GameDay[]>([]);
  const [context, setContext] = useState<Models.GameDayDetails | null>(null);
  const [lineup, setLineup] = useState<Models.DayLineup>(emptyLineup);
  const [lineupPreviewOpen, setLineupPreviewOpen] = useState(false);
  const [date, setDate] = useState(() => todayIn(group.time_zone));
  const [registryLoading, setRegistryLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const activeCode = context?.active_code;
  const rpc = useCallback(
    <K extends keyof RpcResults & string>(name: K, args?: Record<string, unknown>) =>
      dayRpc(name, args, client),
    [client],
  );
  const refresh = async (dayId: string | null | undefined = context?.day.id) => {
    const [registry, list] = await Promise.all([
      rpc('get_group_registry', { p_group_id: group.id }),
      rpc('list_game_days', { p_group_id: group.id }),
    ]);
    setPlayers(registry.players);
    setDays(list);
    if (dayId) {
      const next = await rpc('get_game_day', { p_day_id: dayId });
      setContext(next);
      setLineup(next.lineup ?? emptyLineup());
      setEditDate(next.day.play_date);
    }
  };
  useEffect(() => {
    let active = true;
    Promise.all([
      rpc('get_group_registry', { p_group_id: group.id }),
      rpc('list_game_days', { p_group_id: group.id }),
    ])
      .then(([registry, list]) => {
        if (active) {
          setPlayers(registry.players);
          setDays(list);
        }
      })
      .catch((f) => {
        if (active) setError(errorMessage(f));
      })
      .finally(() => {
        if (active) setRegistryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [rpc, group.id]);
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (failure) {
      setError(errorMessage(failure) || 'Request failed. Refresh before trying again.');
    } finally {
      setBusy(false);
    }
  };
  const change = async (action: string) => {
    await run(async () => {
      if (!context) return;
      const result = await rpc('change_game_day', {
        p_day_id: context.day.id,
        p_expected_version: context.day.version,
        p_action: action,
        p_lineup: action === 'lineup' ? lineup : null,
        p_reason: reason,
      });
      if (result.code || action === 'revoke_code') {
        setContext({
          ...context,
          day: result.day,
          active_code: result.code
            ? { status: 'available', code: result.code }
            : { status: 'none' },
        });
      }
      setReason('');
      await refresh(context.day.id);
      onRegistryChanged?.();
      setMessage(
        action === 'close'
          ? 'Day closed.'
          : action === 'lineup'
            ? 'Lineup saved. The game-day code stays the same. Load it again on the scoreboard before starting a new match to use this lineup.'
            : 'Changes saved.',
      );
    });
  };
  const openDay = (day: Models.GameDay, section: string) => {
    setDayView(section);
    setReason('');
    void run(() => refresh(day.id));
  };
  const askDelete = (day: Models.GameDay) => {
    setError('');
    setDeleting(day);
    setDeleteReason('');
  };
  return (
    <Box hidden={!['players', 'days'].includes(view)}>
      <Stack spacing={2}>
        {view === 'days' && (
          <Typography component="h3" variant="h5">
            Game days
          </Typography>
        )}
        {error && <Alert severity="warning">{error}</Alert>}
        {message && <Alert severity="success">{message}</Alert>}
        <Box hidden={view !== 'players'}>
          <PlayerRegistry
            client={client}
            groupId={group.id}
            group={group}
            players={players}
            loading={registryLoading}
            onChanged={async () => {
              const registry = await rpc('get_group_registry', { p_group_id: group.id });
              setPlayers(registry.players);
              if (context?.day.state !== 'closed')
                setLineup((previous) =>
                  mapTeams((team) => ({
                    ...previous[team],
                    players: previous[team].players.map((person) => {
                      const current = registry.players.find((player) => player.id === person?.id);
                      return current ? { ...person, id: current.id, name: current.name } : null;
                    }),
                  })),
                );
              onRegistryChanged?.();
            }}
          />
        </Box>
        <Box hidden={view !== 'days'}>
          <Stack spacing={2}>
            {context && (
              <Button disabled={busy} onClick={() => run(() => refresh())}>
                Refresh game days
              </Button>
            )}
            <Box hidden={Boolean(context) || creating}>
              <GameDayList
                days={days}
                busy={busy}
                loading={registryLoading}
                onCreate={() => {
                  setCreating(true);
                  setLineup(emptyLineup());
                  setError('');
                  setMessage('');
                }}
                onRefresh={() => run(() => refresh(null))}
                onOpen={(day) => openDay(day, 'inbox')}
                onEdit={(day) => openDay(day, 'details')}
                onDelete={askDelete}
              />
            </Box>
            {context ? (
              <>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setContext(null);
                    setCreating(false);
                    setLineup(emptyLineup());
                  }}
                >
                  Back to game days
                </Button>
                <Button
                  color="warning"
                  sx={{ alignSelf: 'start' }}
                  disabled={
                    busy || context.receipts.some((receipt) => receipt.decision === 'approved')
                  }
                  onClick={() => askDelete(context.day)}
                >
                  Delete game day
                </Button>
                <Typography component="h4" variant="h6">
                  {context.day.play_date} · {context.day.state} · Version {context.day.version}
                </Typography>
                {activeCode?.status === 'available' ? (
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <TextField
                      label="Game-day code"
                      size="small"
                      value={activeCode.code}
                      slotProps={{
                        input: { readOnly: true, sx: { fontFamily: 'monospace' } },
                      }}
                      onFocus={(event) => event.target.select()}
                    />
                    <Button
                      disabled={busy}
                      sx={{ flexShrink: 0 }}
                      onClick={async () => {
                        setError('');
                        setMessage('');
                        try {
                          await navigator.clipboard.writeText(activeCode.code);
                          setMessage('Code copied.');
                        } catch {
                          setError('Select the code and copy it manually.');
                        }
                      }}
                    >
                      Copy code
                    </Button>
                  </Stack>
                ) : (
                  <Typography color="text.secondary">
                    {activeCode?.status === 'none'
                      ? 'No active game-day code.'
                      : activeCode?.status === 'legacy'
                        ? 'The current code still works, but its value is unavailable. Replace it in Code & status to get a code you can copy.'
                        : 'Game-day code status unavailable.'}
                  </Typography>
                )}
                <SectionNavigation
                  value={dayView}
                  onChange={setDayView}
                  disabled={busy}
                  label="Game day sections"
                  sections={[
                    { id: 'details', label: 'Details' },
                    { id: 'inbox', label: 'Matches' },
                    { id: 'lineup', label: 'Lineup' },
                    { id: 'publish', label: 'Code & status' },
                    { id: 'history', label: 'History' },
                  ]}
                />
              </>
            ) : (
              <>
                {creating && (
                  <>
                    <Button disabled={busy} onClick={() => setCreating(false)}>
                      Cancel creation
                    </Button>
                    <Typography component="h4" variant="h6">
                      Create game day
                    </Typography>
                    <TextField
                      type="date"
                      label="Date"
                      value={date}
                      disabled={busy}
                      onChange={(e) => setDate(e.target.value)}
                      slotProps={{ inputLabel: { shrink: true } }}
                    />
                  </>
                )}
              </>
            )}
            {((!context && creating) || (context && dayView === 'lineup')) && (
              <>
                <Button
                  variant="outlined"
                  sx={{ alignSelf: 'start' }}
                  disabled={
                    busy || !Object.values(lineup).some(({ players }) => players.some(Boolean))
                  }
                  onClick={() => setLineupPreviewOpen(true)}
                >
                  Clean lineup
                </Button>
                <Dialog
                  open={lineupPreviewOpen && view === 'days'}
                  onClose={() => setLineupPreviewOpen(false)}
                  aria-labelledby="clean-lineup-title"
                  fullWidth
                  maxWidth="sm"
                  slotProps={{
                    backdrop: { sx: { bgcolor: 'background.default' } },
                    paper: { sx: { m: 2, width: 'calc(100% - 32px)' } },
                  }}
                >
                  <DialogTitle id="clean-lineup-title">Lineup</DialogTitle>
                  <DialogContent dividers>
                    <Box
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: 2,
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {(['A', 'B'] as const).map((id) => {
                        const team = lineup[id];
                        const teamName = team.name.trim() || (id === 'A' ? 'Team 1' : 'Team 2');
                        const players = team.players
                          .filter((player) => player !== null)
                          .sort((a, b) => playerNames.compare(a.name, b.name));

                        return (
                          <Box key={id}>
                            <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>
                              {teamName}
                            </Typography>
                            <Stack
                              component="ul"
                              role="list"
                              aria-label={teamName}
                              spacing={0.5}
                              sx={{ listStyle: 'none', p: 0, m: 0, mt: 1 }}
                            >
                              {players.map((player) => (
                                <Typography component="li" key={player.id}>
                                  {player.name}
                                </Typography>
                              ))}
                            </Stack>
                          </Box>
                        );
                      })}
                    </Box>
                  </DialogContent>
                  <DialogActions>
                    <Button onClick={() => setLineupPreviewOpen(false)}>Close</Button>
                  </DialogActions>
                </Dialog>
                <DayLineupEditor
                  lineup={lineup}
                  players={players}
                  client={client}
                  groupId={group.id}
                  disabled={busy || context?.day.state === 'closed'}
                  onChange={setLineup}
                  onPlayerAdded={(player) => {
                    setPlayers((previous) => [
                      ...previous.filter((p) => p.id !== player.id),
                      player,
                    ]);
                    onRegistryChanged?.();
                  }}
                />
                {!context && (
                  <Button
                    variant="contained"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const result = await rpc('create_game_day', {
                          p_group_id: group.id,
                          p_date: date,
                          p_lineup: lineup,
                        });
                        setCreating(false);
                        setDayView('publish');
                        await refresh(result.day.id);
                      })
                    }
                  >
                    Create day &amp; code
                  </Button>
                )}
              </>
            )}
            {context && (
              <>
                <Box hidden={dayView !== 'details'}>
                  <Stack
                    component="form"
                    spacing={2}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(async () => {
                        await rpc('edit_game_day', {
                          p_day_id: context.day.id,
                          p_expected_version: context.day.version,
                          p_date: editDate,
                          p_reason: reason,
                        });
                        await refresh(context.day.id);
                        setReason('');
                        setMessage('Game day updated.');
                      });
                    }}
                  >
                    <Typography component="h4" variant="h6">
                      Edit game day
                    </Typography>
                    <TextField
                      type="date"
                      required
                      label="Date"
                      value={editDate}
                      disabled={busy}
                      onChange={(event) => setEditDate(event.target.value)}
                      slotProps={{ inputLabel: { shrink: true } }}
                    />
                    <Typography variant="body2" color="text.secondary">
                      This is the scheduled date. Recorded match dates and season statistics stay
                      unchanged. Use Lineup to edit teams and players; reopen a closed day before
                      changing its lineup.
                    </Typography>
                    <TextField
                      required
                      label="Reason for date change"
                      value={reason}
                      disabled={busy}
                      onChange={(event) => setReason(event.target.value)}
                      slotProps={{ htmlInput: { maxLength: 500 } }}
                    />
                    <Button
                      type="submit"
                      variant="contained"
                      disabled={
                        busy || !editDate || !reason.trim() || editDate === context.day.play_date
                      }
                    >
                      Save game day
                    </Button>
                  </Stack>
                </Box>
                <Box hidden={!['lineup', 'publish'].includes(dayView)}>
                  <Stack spacing={2}>
                    {dayView === 'publish' && (
                      <Alert severity="info">
                        Synced matches are finalized automatically. Closing or reopening the day
                        does not change results.
                      </Alert>
                    )}
                    {dayView === 'publish' && activeCode?.status === 'legacy' && (
                      <Typography>
                        Replacing the legacy code invalidates the code already shared with the
                        scoreboard operator.
                      </Typography>
                    )}
                    <TextField
                      label="Reason for day change"
                      value={reason}
                      disabled={busy}
                      onChange={(e) => setReason(e.target.value)}
                      slotProps={{ htmlInput: { maxLength: 500 } }}
                    />
                    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
                      {dayView === 'lineup' && context.day.state === 'open' && (
                        <Button disabled={busy || !reason.trim()} onClick={() => change('lineup')}>
                          Save lineup version
                        </Button>
                      )}
                      {dayView === 'publish' && (
                        <>
                          <Button
                            disabled={busy || !reason.trim() || context.day.lineup_version === 0}
                            onClick={() =>
                              change(
                                activeCode?.status === 'legacy'
                                  ? 'replace_legacy_code'
                                  : 'rotate_code',
                              )
                            }
                          >
                            {activeCode?.status === 'legacy'
                              ? 'Replace legacy code'
                              : 'Generate new code'}
                          </Button>
                          <Button
                            color="warning"
                            disabled={busy || !reason.trim() || activeCode?.status === 'none'}
                            onClick={() => change('revoke_code')}
                          >
                            Revoke code
                          </Button>
                          <Button
                            variant="contained"
                            disabled={busy || !reason.trim()}
                            onClick={() =>
                              change(context.day.state === 'open' ? 'close' : 'reopen')
                            }
                          >
                            {context.day.state === 'open' ? 'Close day' : 'Reopen day'}
                          </Button>
                        </>
                      )}
                    </Stack>
                  </Stack>
                </Box>
                <Box hidden={dayView !== 'inbox'}>
                  <MatchManager
                    client={client}
                    group={group}
                    dayId={context.day.id}
                    initialDate={context.day.play_date}
                    active={view === 'days' && dayView === 'inbox'}
                    onChanged={() => {
                      void run(async () => {
                        await refresh(context.day.id);
                        onRegistryChanged?.();
                      });
                    }}
                  />
                </Box>
                <Box hidden={dayView !== 'history'}>
                  <Typography component="h4" variant="h6">
                    Private day history &amp; lineup versions
                  </Typography>
                  {context.lineups.map((l) => (
                    <Typography key={l.version}>
                      Lineup {l.version} · {new Date(l.created_at).toLocaleString()}:{' '}
                      {(['A', 'B'] as const)
                        .map(
                          (t) =>
                            `${l.lineup[t].name}: ${l.lineup[t].players.map((p) => p.name).join(', ')}`,
                        )
                        .join(' / ')}
                    </Typography>
                  ))}
                  {context.history.map((h) => (
                    <Box key={h.version} sx={{ mb: 2 }}>
                      <Typography>
                        Version {h.version} · {h.author_id} ·{' '}
                        {new Date(h.created_at).toLocaleString()} · {h.reason}
                      </Typography>
                      <Typography variant="body2">
                        {h.previous_state.state} → {h.new_state.state} · {h.new_state.action}
                      </Typography>
                    </Box>
                  ))}
                </Box>
              </>
            )}
          </Stack>
        </Box>
        <Dialog
          open={Boolean(deleting)}
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
          aria-labelledby="delete-game-day-title"
          fullWidth
          maxWidth="xs"
        >
          <DialogTitle id="delete-game-day-title">
            Delete game day {deleting?.play_date}?
          </DialogTitle>
          <DialogContent>
            <Stack spacing={2} sx={{ pt: 1 }}>
              <Typography>
                This permanently deletes the day and its lineups. Days with finalized matches cannot
                be deleted. Its access code will stop working. Players remain registered.
              </Typography>
              {error && <Alert severity="warning">{error}</Alert>}
              <TextField
                required
                label="Reason for deleting day"
                value={deleteReason}
                disabled={busy}
                onChange={(event) => setDeleteReason(event.target.value)}
                slotProps={{ htmlInput: { maxLength: 500 } }}
              />
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              color="warning"
              disabled={busy || !deleteReason.trim()}
              onClick={() =>
                run(async () => {
                  if (!deleting) return;
                  await rpc('delete_game_day', {
                    p_group_id: group.id,
                    p_day_id: deleting.id,
                    p_expected_version: deleting.version,
                    p_reason: deleteReason,
                  });
                  setDeleting(null);
                  setContext(null);
                  setReason('');
                  setLineup(emptyLineup());
                  await refresh(null);
                  onRegistryChanged?.();
                  setMessage('Game day deleted.');
                })
              }
            >
              Delete day
            </Button>
          </DialogActions>
        </Dialog>
      </Stack>
    </Box>
  );
};
