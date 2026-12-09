import type { CommunityPlayerMergePreview } from './models';
import type { RpcClient, RpcResults } from './transport';
import { requestRpc } from './transport';
export const remoteCommunities = (client: RpcClient) => {
  const rpc = async <K extends keyof RpcResults & string>(
    name: K,
    args?: Record<string, unknown>,
  ) => {
    const { data, error } = await requestRpc(client, name, args);
    if (error) throw error;
    return data;
  };
  return {
    list: () => rpc('list_my_communities'),
    create: (name: string, region: string) =>
      rpc('create_community', { p_name: name.trim(), p_region: region.trim() }),
    administrators: (id: string) => rpc('list_community_admins', { p_community_id: id }),
    authorize: (id: string, email: string) =>
      rpc('grant_community_admin', { p_community_id: id, p_email: email.trim().toLowerCase() }),
    revoke: (id: string, userId: string) =>
      rpc('revoke_community_admin', { p_community_id: id, p_user_id: userId }),
    players: (id: string, query = '', page = 1) =>
      rpc('list_community_players', { p_community_id: id, p_query: query, p_page: page }),
    searchMemberships: (id: string, query: string) =>
      rpc('search_community_player_memberships', { p_community_id: id, p_query: query.trim() }),
    previewMerge: (id: string, keptPersonId: string, sourcePersonId: string) =>
      rpc('preview_community_player_merge', {
        p_community_id: id,
        p_kept_person_id: keptPersonId,
        p_source_person_id: sourcePersonId,
      }),
    confirmMerge: (id: string, preview: CommunityPlayerMergePreview) =>
      rpc('confirm_community_player_merge', {
        p_community_id: id,
        p_kept_person_id: preview.kept_person_id,
        p_source_person_id: preview.source_person_id,
        p_preview: preview,
      }),
    importPlayers: (groupId: string, ids: string[], category: string) =>
      rpc('import_community_players', {
        p_group_id: groupId,
        p_person_ids: ids,
        p_category: category,
      }),
  };
};
