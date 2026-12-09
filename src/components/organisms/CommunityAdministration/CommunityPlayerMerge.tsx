import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import { errorMessage } from '../../../game/errors';
import { remoteCommunities } from '../../../remote/communities';
import type {
  CommunityPlayerMembership,
  CommunityPlayerMergePreview,
} from '../../../remote/models';
import type { RpcClient } from '../../../remote/transport';

type Props = {
  client: RpcClient;
  communityId: string;
  busy: boolean;
  setBusy: (value: boolean) => void;
};

const membershipLabel = (player: CommunityPlayerMembership) =>
  `${player.name} · ${player.group_name} · ${player.display_id} · ${player.category === 'regular' ? 'Regular' : 'Sub'}`;

export const CommunityPlayerMerge = ({ client, communityId, busy, setBusy }: Props) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CommunityPlayerMembership[] | null>(null);
  const [selected, setSelected] = useState<CommunityPlayerMembership[]>([]);
  const [keptId, setKeptId] = useState('');
  const [preview, setPreview] = useState<CommunityPlayerMergePreview | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const api = remoteCommunities(client);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const review = async () => {
    const source = selected.find((player) => player.person_id !== keptId);
    if (!keptId || !source) return;
    const result = await api.previewMerge(communityId, keptId, source.person_id);
    setPreview(result);
  };

  const confirm = async () => {
    if (!preview) return;
    await api.confirmMerge(communityId, preview);
    setPreview(null);
    setSelected([]);
    setKeptId('');
    setResults(null);
    setMessage('Player memberships were linked.');
    if (query.trim()) setResults(await api.searchMemberships(communityId, query));
  };

  return (
    <Stack spacing={2}>
      <Typography component="h3" variant="h6">
        Merge community players
      </Typography>
      {message && <Alert severity="success">{message}</Alert>}
      {!preview && error && <Alert severity="error">{error}</Alert>}
      <Stack
        component="form"
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        onSubmit={(event) => {
          event.preventDefault();
          if (query.trim())
            void run(async () => setResults(await api.searchMemberships(communityId, query)));
        }}
      >
        <TextField
          label="Player name or ID"
          size="small"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          slotProps={{ htmlInput: { maxLength: 120 } }}
          disabled={busy}
          fullWidth
        />
        <Button type="submit" variant="outlined" disabled={busy || !query.trim()}>
          Search
        </Button>
      </Stack>
      {results?.length === 0 && <Typography role="status">No matching players.</Typography>}
      {results?.map((player) => (
        <Paper key={player.player_id} variant="outlined" sx={{ p: 1.5 }}>
          <Stack
            direction="row"
            sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1 }}
          >
            <Typography variant="body2">{membershipLabel(player)}</Typography>
            <Button
              disabled={
                busy ||
                selected.length === 2 ||
                selected.some((item) => item.person_id === player.person_id)
              }
              onClick={() => setSelected([...selected, player])}
              aria-label={`Select ${player.display_id}`}
            >
              Select
            </Button>
          </Stack>
        </Paper>
      ))}
      {selected.length > 0 && (
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Stack spacing={1}>
            <Typography id="kept-community-player">
              Choose the community identity to keep
            </Typography>
            <RadioGroup
              aria-labelledby="kept-community-player"
              value={keptId}
              onChange={(event) => setKeptId(event.target.value)}
            >
              {selected.map((player) => (
                <FormControlLabel
                  key={player.player_id}
                  value={player.person_id}
                  control={<Radio disabled={busy} />}
                  label={membershipLabel(player)}
                />
              ))}
            </RadioGroup>
            <Stack direction="row" spacing={1}>
              <Button
                disabled={busy}
                onClick={() => {
                  setSelected([]);
                  setKeptId('');
                }}
              >
                Clear selection
              </Button>
              <Button
                variant="contained"
                disabled={busy || selected.length !== 2 || !keptId}
                onClick={() => void run(review)}
              >
                Review merge
              </Button>
            </Stack>
          </Stack>
        </Paper>
      )}
      {preview && (
        <Dialog open onClose={() => !busy && setPreview(null)} fullWidth maxWidth="sm">
          <DialogTitle>Review community player merge</DialogTitle>
          <DialogContent>
            <Stack spacing={1.5}>
              <Typography>Player IDs, categories, and match history will be preserved.</Typography>
              {error && <Alert severity="error">{error}</Alert>}
              {preview.conflicts.length > 0 && (
                <Alert severity="warning">
                  Both identities have a membership in the same group.
                </Alert>
              )}
              {preview.already_merged && (
                <Alert severity="info">These identities were already linked.</Alert>
              )}
              {preview.memberships.map((player) => (
                <Paper key={player.player_id} variant="outlined" sx={{ p: 1.5 }}>
                  <Typography>{membershipLabel(player)}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {player.person_id === preview.kept_person_id
                      ? 'Identity to keep'
                      : 'Membership to link'}
                    {player.deleted_at && ' · Removed'}
                    {preview.conflicts.includes(player.group_id) && ' · Group conflict'}
                  </Typography>
                </Paper>
              ))}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button
              disabled={busy}
              onClick={() => {
                setError('');
                setPreview(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="contained"
              disabled={busy || preview.already_merged || preview.conflicts.length > 0}
              onClick={() => void run(confirm)}
            >
              Confirm merge
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </Stack>
  );
};
