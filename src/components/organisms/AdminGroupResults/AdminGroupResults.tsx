import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';
import { errorMessage } from '../../../game/errors';
import { readRoute } from '../../../public/routes';
import type * as Models from '../../../remote/models';
import { publicGroupSeasonSummary } from '../../../remote/publicStats';
import { SeasonFilters } from '../../molecules/SeasonFilters';
import { GroupSeason } from '../GroupSeason';
import { MatchManager } from '../MatchManager';
import { SeasonDialog } from './SeasonDialog';

export type AdminGroupResultsProps = {
  client: SupabaseClient;
  group: Models.Group;
  view: string;
  onViewChange: (view: string) => void;
  refreshKey?: number;
};

export const AdminGroupResults = ({
  client,
  group,
  view,
  onViewChange,
  refreshKey,
}: AdminGroupResultsProps) => {
  const [seasonId, setSeasonId] = useState<string | null>(null);
  const [data, setData] = useState<Models.SeasonGroupSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [dialog, setDialog] = useState<{ seasonId?: string } | null>(null);
  const [message, setMessage] = useState('');
  const refresh = () => setAttempt((value) => value + 1);
  const selectedSeason = data?.catalog.selection;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    publicGroupSeasonSummary(group.id, { seasonId, includeEmpty: true }, client)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((failure) => {
        if (active) setError(errorMessage(failure) || 'Results could not be loaded. Try again.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, group.id, seasonId, attempt, refreshKey]);

  const navigate = (href: string) => {
    const next = readRoute(href);
    if ('groupId' in next) onViewChange(next.view);
  };

  return (
    <Stack spacing={2}>
      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 2 }}>
        {data && <SeasonFilters catalog={data.catalog} onChange={setSeasonId} disabled={loading} />}
        <Button disabled={loading} onClick={refresh}>
          Refresh results
        </Button>
        <Button variant="outlined" onClick={() => setDialog({})}>
          Start season
        </Button>
        {selectedSeason?.kind === 'custom' && (
          <Button disabled={loading} onClick={() => setDialog({ seasonId: selectedSeason.id })}>
            Edit season
          </Button>
        )}
      </Stack>
      {error && (
        <Alert severity="warning" action={<Button onClick={refresh}>Retry</Button>}>
          {error}
        </Alert>
      )}
      {message && <Alert severity="success">{message}</Alert>}
      {loading && <Typography role="status">Loading results…</Typography>}
      {data && ['overview', 'players'].includes(view) && (
        <GroupSeason
          data={data}
          route={{
            kind: 'group',
            matchId: null,
            groupId: group.id,
            view,
            season: null,
            page: 1,
            pageSize: 5,
          }}
          loading={loading}
          refresh={refresh}
          client={client}
          hideNavigation
          onNavigate={navigate}
        />
      )}
      {data && (
        <Box hidden={view !== 'matches'}>
          <MatchManager
            client={client}
            group={group}
            active={view === 'matches'}
            seasonId={selectedSeason?.id ?? null}
            refreshKey={attempt}
            onChanged={refresh}
          />
        </Box>
      )}
      {dialog && (
        <SeasonDialog
          client={client}
          groupId={group.id}
          seasonId={dialog.seasonId}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setDialog(null);
            setSeasonId(id);
            if (dialog.seasonId) refresh();
            setMessage(dialog.seasonId ? 'Season updated.' : 'Season started.');
          }}
        />
      )}
    </Stack>
  );
};
