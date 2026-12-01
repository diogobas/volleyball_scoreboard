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
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { errorMessage } from '../../../game/errors';
import type { EditableSeason } from '../../../remote/models';
import {
  getGroupSeason,
  previewGroupSeason,
  previewGroupSeasonEdit,
  startGroupSeason,
  updateGroupSeason,
} from '../../../remote/seasons';
import type { RpcClient } from '../../../remote/transport';

export const SeasonDialog = ({
  client,
  groupId,
  seasonId,
  onClose,
  onSaved,
}: {
  client: RpcClient;
  groupId: string;
  seasonId?: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) => {
  const [name, setName] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [season, setSeason] = useState<EditableSeason | null>(null);
  const [loading, setLoading] = useState(Boolean(seasonId));
  const [attempt, setAttempt] = useState(0);
  const [impact, setImpact] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const title = seasonId ? 'Edit season' : 'Start season';
  const dates = { startsOn: startDate, endsOn: endDate || null };
  const datesChanged =
    !season || season.starts_on !== dates.startsOn || season.ends_on !== dates.endsOn;
  const changed = datesChanged || season?.name !== name.trim();
  const impactSubject = impact === 1 ? 'One published match' : `${impact} published matches`;

  useEffect(() => {
    if (!seasonId) return;
    let active = true;
    setLoading(true);
    setError('');
    getGroupSeason(client, groupId, seasonId)
      .then((result) => {
        if (!active) return;
        setSeason(result);
        setName(result.name);
        setStartDate(result.starts_on);
        setEndDate(result.ends_on ?? '');
      })
      .catch((failure) => {
        if (active) setError(errorMessage(failure) || 'The season could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, groupId, seasonId, attempt]);

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving.current || loading || (seasonId && !season) || !changed) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      if (season) {
        let expectedMatchCount = impact;
        if (datesChanged && impact === null) {
          expectedMatchCount = await previewGroupSeasonEdit(client, groupId, season, dates);
          if (expectedMatchCount > 0) {
            setImpact(expectedMatchCount);
            return;
          }
        }
        onSaved(
          await updateGroupSeason(client, groupId, season, {
            name: name.trim(),
            ...dates,
            expectedMatchCount,
          }),
        );
        return;
      }
      if (impact === null) {
        const preview = await previewGroupSeason(client, groupId, dates);
        if (preview.retroactive || preview.match_count > 0) {
          setImpact(preview.match_count);
          return;
        }
      }
      onSaved(
        await startGroupSeason(client, groupId, {
          name: name.trim(),
          ...dates,
          expectedMatchCount: impact,
        }),
      );
    } catch (failure) {
      setImpact(null);
      setError(errorMessage(failure) || 'The season could not be saved. Try again.');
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
      aria-labelledby="season-dialog-title"
    >
      <Stack component="form" onSubmit={submit}>
        <DialogTitle id="season-dialog-title">{title}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {loading && <Typography role="status">Loading season…</Typography>}
            {error && (
              <Alert
                severity="warning"
                action={
                  seasonId && !season && !loading ? (
                    <Button onClick={() => setAttempt((value) => value + 1)}>Retry</Button>
                  ) : undefined
                }
              >
                {error}
              </Alert>
            )}
            <TextField
              label="Season name"
              required
              disabled={busy || loading}
              value={name}
              slotProps={{ htmlInput: { maxLength: 100 } }}
              onChange={(event) => setName(event.target.value)}
            />
            <TextField
              label="Start date"
              type="date"
              required
              disabled={busy || loading}
              value={startDate}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: '9999-12-31' } }}
              onChange={(event) => {
                setStartDate(event.target.value);
                setImpact(null);
              }}
            />
            <TextField
              label="End date"
              type="date"
              disabled={busy || loading}
              value={endDate}
              helperText="Optional. Leave blank to end the day before the next season starts."
              slotProps={{
                inputLabel: { shrink: true },
                htmlInput: { min: startDate || undefined, max: '9999-12-31' },
              }}
              onChange={(event) => {
                setEndDate(event.target.value);
                setImpact(null);
              }}
            />
            {impact !== null && (
              <Alert severity="info">
                {impactSubject} will {season ? 'change seasons.' : 'move to this season.'}
              </Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="contained"
            disabled={
              busy ||
              loading ||
              Boolean(seasonId && !season) ||
              !changed ||
              !name.trim() ||
              !startDate
            }
          >
            {seasonId
              ? impact === null
                ? 'Save changes'
                : 'Confirm changes'
              : impact === null
                ? 'Start season'
                : 'Confirm start'}
          </Button>
        </DialogActions>
      </Stack>
    </Dialog>
  );
};
