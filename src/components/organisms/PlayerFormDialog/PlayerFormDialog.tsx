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
} from '@mui/material';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useId, useRef, useState } from 'react';
import { errorMessage } from '../../../game/errors';
import { createLocalId } from '../../../game/storage';
import { dayRpc } from '../../../remote/gameDays';
import type * as Models from '../../../remote/models';
import { PlayerProfileFields } from '../../molecules/PlayerProfileFields/PlayerProfileFields';
export type PlayerDraft = Pick<Models.RegisteredPlayer, 'id' | 'name'> &
  Partial<Models.RegisteredPlayer>;
export type PlayerFormDialogProps = {
  client: SupabaseClient;
  groupId: string;
  player?: PlayerDraft | null;
  onClose: () => void;
  onSaved: (player: Models.RegisteredPlayer) => void | Promise<void>;
};

export const PlayerFormDialog = ({
  client,
  groupId,
  player,
  onClose,
  onSaved,
}: PlayerFormDialogProps) => {
  const titleId = useId();
  const saving = useRef(false);
  const [draft, setDraft] = useState<PlayerDraft>(
    () => player ?? { id: createLocalId(), name: '', category: 'sub' },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const communityProfile = Boolean(player?.community_person_id);
  const save = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (saving.current || !draft.name.trim()) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await dayRpc(
        'save_group_player_profile',
        {
          p_group_id: groupId,
          p_player_id: draft.id,
          p_name: draft.name.trim(),
          p_category: draft.category ?? 'sub',
          p_sex: draft.sex || null,
          p_preferred_positions: draft.preferred_positions ?? [],
          p_expected_version: draft.version ?? null,
        },
        client,
      );
      onSaved(saved);
    } catch (failure) {
      setError(errorMessage(failure) || 'The change could not be confirmed. Retry to confirm it.');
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
      onClose={() => {
        if (!busy) onClose();
      }}
      aria-labelledby={titleId}
    >
      <Box component="form" onSubmit={save}>
        <DialogTitle id={titleId}>{draft.version ? 'Edit player' : 'Add player'}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {error && <Alert severity="warning">{error}</Alert>}
            <TextField
              autoFocus
              required
              label="Player name"
              value={draft.name}
              disabled={busy}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, name: event.target.value }))
              }
              slotProps={{ htmlInput: { maxLength: 60 }, input: { readOnly: communityProfile } }}
              helperText={communityProfile ? 'Edit this name in the community profile.' : undefined}
            />
            <TextField
              select
              label="Player category"
              value={draft.category ?? 'sub'}
              disabled={busy}
              slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, category: event.target.value }))
              }
            >
              <option value="regular">Regular</option>
              <option value="sub">Sub</option>
            </TextField>
            {!communityProfile && (
              <PlayerProfileFields
                sex={draft.sex}
                positions={draft.preferred_positions ?? []}
                disabled={busy}
                onSexChange={(sex) => setDraft((previous) => ({ ...previous, sex }))}
                onPositionsChange={(preferred_positions) =>
                  setDraft((previous) => ({ ...previous, preferred_positions }))
                }
              />
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={busy || !draft.name.trim()}>
            Save player
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
};
