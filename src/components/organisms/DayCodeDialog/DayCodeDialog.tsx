import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { SubmitEvent } from 'react';
import { useState } from 'react';
import { errorMessage } from '../../../game/errors';
import { TEAM_IDS } from '../../../game/match';
import type { DayContext } from '../../../game/types';
import { redeemDayCode } from '../../../remote/gameDays';

export interface DayCodeDialogProps {
  onClose: () => void;
  onConfirm: (context: DayContext) => void | Promise<void>;
  confirmLabel?: string;
  initialCode?: string;
  confirmBlockedReason?: string;
}

export const DayCodeDialog = ({
  onClose,
  onConfirm,
  confirmLabel = 'Use this day',
  initialCode = '',
  confirmBlockedReason,
}: DayCodeDialogProps) => {
  const [code, setCode] = useState(initialCode);
  const [preview, setPreview] = useState<DayContext | null>(null);
  const [pending, setPending] = useState<'checking' | 'applying' | null>(null);
  const [error, setError] = useState('');
  const load = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !code.trim()) return;
    setPending('checking');
    setError('');
    setPreview(null);
    try {
      setPreview(await redeemDayCode(code));
    } catch (failure) {
      setError(errorMessage(failure) || 'The code could not be checked. Please retry.');
    } finally {
      setPending(null);
    }
  };
  const confirm = async () => {
    if (pending || !preview || confirmBlockedReason) return;
    setPending('applying');
    setError('');
    try {
      await onConfirm(preview);
    } catch (failure) {
      setError(errorMessage(failure) || 'The lineup could not be saved. Please retry.');
    } finally {
      setPending(null);
    }
  };
  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={() => {
        if (pending !== 'applying') onClose();
      }}
      aria-labelledby="day-code-title"
    >
      <DialogTitle id="day-code-title">Game-day code</DialogTitle>
      <DialogContent>
        <Stack spacing={2} component="form" onSubmit={load} sx={{ pt: 1 }}>
          <Typography>
            Ask the group administrator for the code. Connecting requires internet; playing and
            saving work offline.
          </Typography>
          <TextField
            label="Code"
            placeholder="AB7K9"
            helperText="Letters can be uppercase or lowercase."
            required
            value={code}
            disabled={Boolean(pending)}
            onChange={(event) => {
              setCode(event.target.value);
              setPreview(null);
              setError('');
            }}
            autoComplete="off"
            slotProps={{ htmlInput: { autoCapitalize: 'characters', spellCheck: false } }}
          />
          <Button type="submit" disabled={Boolean(pending) || !code.trim()}>
            {pending === 'checking' ? 'Checking code…' : 'Check code'}
          </Button>
          {confirmBlockedReason && <Alert severity="info">{confirmBlockedReason}</Alert>}
          {error && <Alert severity="warning">{error}</Alert>}
          {preview && (
            <>
              <Typography variant="h6">
                {preview.group_name} · {preview.play_date}
              </Typography>
              {TEAM_IDS.map((team) => (
                <Typography key={team}>
                  {preview.lineup[team].name}:{' '}
                  {preview.lineup[team].players.map((p) => p.name).join(', ')}
                </Typography>
              ))}
              <Typography variant="caption">Lineup version {preview.lineup_version}</Typography>
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={pending === 'applying'} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="contained"
          disabled={Boolean(pending || !preview || confirmBlockedReason)}
          onClick={confirm}
        >
          {pending === 'applying' ? 'Please wait…' : confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
