import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useRef, useState } from 'react';
import { errorMessage } from '../../../game/errors';
import { positionLabel, sexLabel } from '../../../game/playerProfile';
import { dayRpc } from '../../../remote/gameDays';
import type { CommunityProfileFields, CommunityProfileForEdit } from '../../../remote/models';
import type { RpcClient } from '../../../remote/transport';
import { PlayerProfileFields } from '../../molecules/PlayerProfileFields/PlayerProfileFields';

type Props = {
  client: RpcClient;
  groupId: string;
  playerId: string;
  profile: CommunityProfileForEdit;
  onClose: () => void;
  onSaved: () => void;
};

export const CommunityProfileDialog = ({
  client,
  groupId,
  playerId,
  profile,
  onClose,
  onSaved,
}: Props) => {
  const [changes, setChanges] = useState<CommunityProfileFields>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const draft = { ...profile.shared, ...changes };
  const canSave =
    Object.keys(changes).length > 0 && (draft.name === undefined || !!draft.name.trim());
  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await dayRpc(
        'save_community_player_profile_fields',
        {
          p_group_id: groupId,
          p_player_id: playerId,
          p_changes: changes,
          p_expected: profile,
        },
        client,
      );
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open fullWidth maxWidth="sm" onClose={() => !busy && onClose()}>
      <DialogTitle>Edit community profile</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <Typography variant="body2">
            Saved fields appear on this player’s profile in every linked group.
          </Typography>
          {draft.name !== undefined && (
            <TextField
              label="Player name"
              required
              value={draft.name}
              disabled={busy}
              slotProps={{ htmlInput: { maxLength: 60 } }}
              onChange={(event) =>
                setChanges((previous) => ({ ...previous, name: event.target.value }))
              }
            />
          )}
          {profile.memberships.length > 1 && (
            <Stack spacing={1}>
              <Typography variant="subtitle2">Values in the group registries</Typography>
              {profile.memberships.map((membership) => (
                <Paper key={membership.player_id} variant="outlined" sx={{ p: 1.5 }}>
                  <Typography>{membership.group_name}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {sexLabel(membership.sex)} ·{' '}
                    {membership.preferred_positions.map(positionLabel).join(', ') ||
                      'No preferred positions'}
                  </Typography>
                  <Button
                    disabled={busy}
                    aria-label={`Use values from ${membership.group_name}`}
                    onClick={() =>
                      setChanges((previous) => ({
                        ...previous,
                        sex: membership.sex,
                        preferred_positions: membership.preferred_positions,
                      }))
                    }
                  >
                    Use these values
                  </Button>
                </Paper>
              ))}
            </Stack>
          )}
          <PlayerProfileFields
            sex={draft.sex}
            positions={draft.preferred_positions ?? []}
            disabled={busy}
            onSexChange={(sex) => setChanges((previous) => ({ ...previous, sex }))}
            onPositionsChange={(preferred_positions) =>
              setChanges((previous) => ({ ...previous, preferred_positions }))
            }
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button variant="contained" disabled={busy || !canSave} onClick={() => void save()}>
          Save community profile
        </Button>
      </DialogActions>
    </Dialog>
  );
};
