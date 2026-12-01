import { requestRpc, type RpcClient } from './transport';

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

export const previewGroupSeason = async (client: RpcClient, groupId: string, date: string) => {
  const { data, error } = await requestRpc(client, 'preview_group_season', {
    p_group_id: groupId,
    p_starts_on: date,
  });
  if (error) throw error;
  if (typeof data?.retroactive !== 'boolean' || !Number.isInteger(data.match_count))
    throw new Error('The season preview could not be loaded. Retry to continue.');
  return data;
};

export const startGroupSeason = async (
  client: RpcClient,
  groupId: string,
  name: string,
  date: string,
  expectedMatchCount: number | null,
) => {
  const { data, error } = await requestRpc(client, 'start_group_season', {
    p_group_id: groupId,
    p_name: name,
    p_starts_on: date,
    p_expected_match_count: expectedMatchCount,
  });
  if (error) throw error;
  if (!data?.id) throw new Error('The new season could not be confirmed. Refresh results.');
  return data.id;
};
