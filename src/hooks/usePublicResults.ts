import { useEffect, useState } from 'react';
import { errorMessage } from '../game/errors';
import { publicCommunityPlayerHref, requestedSeasonId } from '../public/routes';
import type { PublicRoute } from '../public/routeTypes';
import type {
  PublicCommunity,
  SeasonGroupSummary,
  PublicMatch,
  SeasonPlayerProfile,
} from '../remote/models';
import {
  publicCommunity,
  publicGroupSeasonSummary,
  publicMatchDetails,
  publicPlayerSeasonProfile,
} from '../remote/publicStats';
export type PublicResultsData =
  PublicCommunity | SeasonGroupSummary | PublicMatch | SeasonPlayerProfile;

export interface PublicResultsServices {
  community: typeof publicCommunity;
  group: typeof publicGroupSeasonSummary;
  match: typeof publicMatchDetails;
  player: typeof publicPlayerSeasonProfile;
}

const services: PublicResultsServices = {
  community: publicCommunity,
  group: publicGroupSeasonSummary,
  match: publicMatchDetails,
  player: publicPlayerSeasonProfile,
};

export const usePublicResults = (route: PublicRoute, dependencies = services) => {
  const groupId = 'groupId' in route ? route.groupId : undefined;
  const communityId = 'communityId' in route ? route.communityId : undefined;
  const matchId = route.kind === 'match' ? route.matchId : undefined;
  const playerId = route.kind === 'player' ? route.playerId : undefined;
  const season = 'season' in route ? route.season : null;
  const period = 'period' in route ? route.period : undefined;
  const routeSeasonId = 'seasonId' in route ? route.seasonId : undefined;
  const page = 'page' in route ? route.page : undefined;
  const pageSize = 'pageSize' in route ? route.pageSize : undefined;
  const [data, setData] = useState<PublicResultsData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!['community', 'group', 'match', 'player'].includes(route.kind)) return;
    let active = true;
    const requestedHash = window.location.hash;
    const seasonId = requestedSeasonId(season, period, routeSeasonId);
    setLoading(true);
    setError('');
    const request =
      route.kind === 'player'
        ? dependencies.player(groupId!, playerId!, {
            ...(communityId ? { communityId } : {}),
            seasonId,
            page,
            pageSize,
          })
        : route.kind === 'community'
          ? dependencies.community(communityId!)
          : route.kind === 'match'
            ? dependencies.match(groupId!, matchId!)
            : dependencies.group(groupId!, { seasonId, page, pageSize });
    request
      .then((result) => {
        if (!active) return;
        setData(result);
        if (
          route.kind === 'player' &&
          'statistics' in result &&
          result.community_player_ref &&
          result.group.community?.display_id &&
          result.group.display_id &&
          (communityId !== result.group.community.display_id ||
            playerId !== result.community_player_ref ||
            groupId !== result.group.display_id) &&
          window.location.hash === requestedHash
        ) {
          window.location.replace(
            publicCommunityPlayerHref(
              result.group.community.display_id,
              result.community_player_ref,
              result.group.display_id,
              { season, period, seasonId: routeSeasonId, page, pageSize },
            ),
          );
        }
      })
      .catch((failure) => {
        if (active)
          setError(
            errorMessage(failure) ||
              'Results could not be loaded. Check your connection and retry.',
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    route.kind,
    communityId,
    groupId,
    matchId,
    playerId,
    season,
    period,
    routeSeasonId,
    page,
    pageSize,
    attempt,
    dependencies,
  ]);
  const refresh = () => setAttempt((value) => value + 1);
  return { data, error, loading, refresh };
};
