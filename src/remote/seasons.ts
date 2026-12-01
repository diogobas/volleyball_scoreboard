import { requestRpc, type RpcClient } from './transport';
import type { EditableSeason } from './models';

export const listSeasonMatches = async (
  client: RpcClient,
  groupId: string,
  seasonId: string | null,
  { query, page, pageSize }: { query: string; page: number; pageSize: number },
) => {
  const { data, error } = await requestRpc(client, 'list_group_season_matches', {
    p_group_id: groupId,
    p_season_id: seasonId,
    p_query: query,
    p_page: page,
    p_page_size: pageSize,
  });
  if (error) throw error;
  if (
    data?.group?.id !== groupId ||
    !Array.isArray(data.matches) ||
    !Array.isArray(data.catalog?.options) ||
    !Number.isInteger(data.total) ||
    !Number.isInteger(data.page) ||
    data.page_size !== pageSize
  )
    throw new Error('Matches could not be loaded. Refresh and try again.');
  return data;
};

type SeasonDates = { startsOn: string; endsOn: string | null };
type SeasonDraft = SeasonDates & { name: string; expectedMatchCount: number | null };

export const previewGroupSeason = async (
  client: RpcClient,
  groupId: string,
  dates: SeasonDates,
) => {
  const { data, error } = await requestRpc(client, 'preview_group_season', {
    p_group_id: groupId,
    p_starts_on: dates.startsOn,
    p_ends_on: dates.endsOn,
  });
  if (error) throw error;
  if (typeof data?.retroactive !== 'boolean' || !Number.isInteger(data.match_count))
    throw new Error('The season preview could not be loaded. Retry to continue.');
  return data;
};

export const startGroupSeason = async (client: RpcClient, groupId: string, draft: SeasonDraft) => {
  const { data, error } = await requestRpc(client, 'start_group_season', {
    p_group_id: groupId,
    p_name: draft.name,
    p_starts_on: draft.startsOn,
    p_ends_on: draft.endsOn,
    p_expected_match_count: draft.expectedMatchCount,
  });
  if (error) throw error;
  if (!data?.id) throw new Error('The new season could not be confirmed. Refresh results.');
  return data.id;
};

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export const getGroupSeason = async (client: RpcClient, groupId: string, seasonId: string) => {
  const { data, error } = await requestRpc(client, 'get_group_season', {
    p_group_id: groupId,
    p_season_id: seasonId,
  });
  if (error) throw error;
  if (
    data?.id !== seasonId ||
    typeof data.name !== 'string' ||
    !isoDate.test(data.starts_on) ||
    (data.ends_on !== null && !isoDate.test(data.ends_on)) ||
    !Number.isInteger(data.version)
  )
    throw new Error('The season could not be loaded. Try again.');
  return data;
};

export const previewGroupSeasonEdit = async (
  client: RpcClient,
  groupId: string,
  season: EditableSeason,
  dates: SeasonDates,
) => {
  const { data, error } = await requestRpc(client, 'preview_group_season_edit', {
    p_group_id: groupId,
    p_season_id: season.id,
    p_starts_on: dates.startsOn,
    p_ends_on: dates.endsOn,
    p_expected_version: season.version,
  });
  if (error) throw error;
  if (!Number.isInteger(data?.match_count))
    throw new Error('The season preview could not be loaded. Try again.');
  return data.match_count;
};

export const updateGroupSeason = async (
  client: RpcClient,
  groupId: string,
  season: EditableSeason,
  draft: SeasonDraft,
) => {
  const { data, error } = await requestRpc(client, 'update_group_season', {
    p_group_id: groupId,
    p_season_id: season.id,
    p_name: draft.name,
    p_starts_on: draft.startsOn,
    p_ends_on: draft.endsOn,
    p_expected_version: season.version,
    p_expected_match_count: draft.expectedMatchCount,
  });
  if (error) throw error;
  if (data?.id !== season.id)
    throw new Error('The update could not be confirmed. Refresh results.');
  return data.id;
};
