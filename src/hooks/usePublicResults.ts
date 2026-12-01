import { useEffect, useState } from 'react';
import { errorMessage } from '../game/errors';
import { requestedSeasonId } from '../public/routes';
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
  const communityId = route.kind === 'community' ? route.communityId : undefined;
  const matchId = route.kind === 'match' ? route.matchId : undefined;
  const playerId = route.kind === 'player' ? route.playerId : undefined;
  const seasonId =
    'season' in route ? requestedSeasonId(route.season, route.period, route.seasonId) : null;
  const page = 'page' in route ? route.page : undefined;
  const pageSize = 'pageSize' in route ? route.pageSize : undefined;
  const [data, setData] = useState<PublicResultsData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!['community', 'group', 'match', 'player'].includes(route.kind)) return;
    let active = true;
    setLoading(true);
    setError('');
    const request =
      route.kind === 'player'
        ? dependencies.player(groupId!, playerId!, {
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
        if (active) setData(result);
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
    seasonId,
    page,
    pageSize,
    attempt,
    dependencies,
  ]);
  const refresh = () => setAttempt((value) => value + 1);
  return { data, error, loading, refresh };
};
