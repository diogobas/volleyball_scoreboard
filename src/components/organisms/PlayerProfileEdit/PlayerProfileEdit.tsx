import { Alert, Button, Stack } from '@mui/material';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../../game/errors';
import { getAdminClient, getRemoteClient } from '../../../remote/client';
import { dayRpc } from '../../../remote/gameDays';
import type * as Models from '../../../remote/models';
import type { AsyncAction } from '../../types';
import { PlayerFormDialog } from '../PlayerFormDialog';
import { CommunityProfileDialog } from './CommunityProfileDialog';
export type PlayerProfileEditProps = { groupId: string; playerId: string; onSaved: AsyncAction };

export const PlayerProfileEdit = ({ groupId, playerId, onSaved }: PlayerProfileEditProps) => {
  const generation = useRef(0);
  const [clients] = useState(() => [
    ...new Set(
      [getAdminClient(), getRemoteClient()].filter((client): client is SupabaseClient =>
        Boolean(client),
      ),
    ),
  ]);
  const [access, setAccess] = useState<{
    client: SupabaseClient;
    player: Models.RegisteredPlayer;
    canEditCommunityProfile: boolean;
  } | null>(null);
  const [editing, setEditing] = useState(false);
  const [communityProfile, setCommunityProfile] = useState<Models.CommunityProfileForEdit | null>(
    null,
  );
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const identities = new Map();
    const subscriptions = clients.map(
      (client) =>
        client.auth.onAuthStateChange((_event, session) => {
          const identity = session?.user.id ?? null;
          if (identities.has(client) && identities.get(client) === identity) return;
          identities.set(client, identity);
          generation.current++;
          setAccess(null);
          setEditing(false);
          setCommunityProfile(null);
          setError('');
          setAttempt((value) => value + 1);
        }).data.subscription,
    );
    return () => subscriptions.forEach((subscription) => subscription.unsubscribe());
  }, [clients]);
  useEffect(() => {
    let active = true;
    const requestGeneration = generation;
    requestGeneration.current++;
    setAccess(null);
    setEditing(false);
    setCommunityProfile(null);
    (async () => {
      for (const client of clients) {
        try {
          const { data, error } = await client.auth.getSession();
          if (error || !data.session) continue;
          const registry = await dayRpc('get_group_registry', { p_group_id: groupId }, client);
          const shared = registry.group?.community_id
            ? await dayRpc(
                'get_community_player_profile_for_edit',
                { p_group_id: groupId, p_player_id: playerId },
                client,
              ).catch(() => null)
            : null;
          const current = await client.auth.getSession();
          if (!active) return;
          if (current.error || current.data.session?.user.id !== data.session.user.id) continue;
          const player =
            registry?.group?.id === groupId &&
            registry.players?.find((person) => person.id === playerId);
          if (player) {
            setAccess({ client, player, canEditCommunityProfile: Boolean(shared) });
            return;
          }
        } catch {
          /* Public profiles remain available without administrative access. */
        }
      }
    })();
    return () => {
      active = false;
      requestGeneration.current++;
    };
  }, [clients, groupId, playerId, attempt]);
  if (!access) return null;
  return (
    <Stack spacing={1} sx={{ alignItems: 'start' }}>
      {error && <Alert severity="warning">{error}</Alert>}
      <Button
        variant="outlined"
        onClick={async () => {
          setError('');
          const requestGeneration = generation.current;
          try {
            const registry = await dayRpc(
              'get_group_registry',
              { p_group_id: groupId },
              access.client,
            );
            if (requestGeneration !== generation.current) return;
            const player =
              registry?.group?.id === groupId &&
              registry.players?.find((person) => person.id === playerId);
            if (!player)
              throw new Error('Player is no longer in this registry. Refresh the profile.');
            setAccess((previous) => (previous ? { ...previous, player } : null));
            setEditing(true);
          } catch (failure) {
            setError(errorMessage(failure));
          }
        }}
      >
        Edit player
      </Button>
      {access.canEditCommunityProfile && (
        <Button
          variant="outlined"
          onClick={async () => {
            setError('');
            const requestGeneration = generation.current;
            try {
              const current = await dayRpc(
                'get_community_player_profile_for_edit',
                { p_group_id: groupId, p_player_id: playerId },
                access.client,
              );
              if (requestGeneration !== generation.current) return;
              if (!current) throw new Error('Community profile editing is unavailable.');
              setCommunityProfile(current);
            } catch (failure) {
              if (requestGeneration === generation.current) setError(errorMessage(failure));
            }
          }}
        >
          Edit community profile
        </Button>
      )}
      {communityProfile && (
        <CommunityProfileDialog
          client={access.client}
          groupId={groupId}
          playerId={playerId}
          profile={communityProfile}
          onClose={() => setCommunityProfile(null)}
          onSaved={() => {
            setCommunityProfile(null);
            onSaved();
          }}
        />
      )}
      {editing && (
        <PlayerFormDialog
          client={access.client}
          groupId={groupId}
          player={access.player}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setAttempt((value) => value + 1);
            onSaved();
          }}
        />
      )}
    </Stack>
  );
};
