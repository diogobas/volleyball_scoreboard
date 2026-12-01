import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
} from '@mui/material';
import { useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { errorMessage } from '../../../game/errors';
import { previewGroupSeason, startGroupSeason } from '../../../remote/seasons';
import type { RpcClient } from '../../../remote/transport';

export const StartSeasonDialog = ({
  client,
  groupId,
  onClose,
  onSaved,
}: {
  client: RpcClient;
  groupId: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) => {
  const [name, setName] = useState('');
  const [date, setDate] = useState('');
  const [impact, setImpact] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      if (impact === null) {
        const preview = await previewGroupSeason(client, groupId, date);
        if (preview.retroactive) {
          setImpact(preview.match_count);
          return;
        }
      }
      onSaved(await startGroupSeason(client, groupId, name.trim(), date, impact));
    } catch (failure) {
      setImpact(null);
      setError(errorMessage(failure) || 'The season could not be started. Retry to continue.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      fullWidth
      maxWidth="xs"
      onClose={busy ? undefined : onClose}
      aria-labelledby="start-season-title"
    >
      <Stack component="form" onSubmit={submit}>
        <DialogTitle id="start-season-title">Start season</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {error && <Alert severity="warning">{error}</Alert>}
            <TextField
              label="Season name"
              required
              disabled={busy}
              value={name}
              slotProps={{ htmlInput: { maxLength: 100 } }}
              onChange={(event) => setName(event.target.value)}
            />
            <TextField
              label="Start date"
              type="date"
              required
              disabled={busy}
              value={date}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: '9999-12-31' } }}
              onChange={(event) => {
                setDate(event.target.value);
                setImpact(null);
              }}
            />
            {impact !== null && (
              <Alert severity="info">
                {impact === 1
                  ? 'One published match will move to this season.'
                  : `${impact} published matches will move to this season.`}
              </Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={busy || !name.trim() || !date}>
            {impact === null ? 'Start season' : 'Confirm start'}
          </Button>
        </DialogActions>
      </Stack>
    </Dialog>
  );
};
