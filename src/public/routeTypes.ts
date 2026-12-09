export interface GroupHrefOptions {
  season?: number | null;
  seasonId?: string | null;
  page?: number;
  matchId?: string | null;
  view?: string;
  pageSize?: number;
  period?: string;
}

interface GroupRouteBase {
  groupId: string;
  season: number | null;
  seasonId?: string;
  page: number;
  pageSize: number;
  view: string;
  period?: string;
}
export type GroupRoute = GroupRouteBase &
  (
    | { kind: 'group'; matchId: null }
    | { kind: 'match'; matchId: string }
    | { kind: 'player'; playerId: string; matchId: null; communityId?: string }
  );
export type PublicRoute =
  | GroupRoute
  | { kind: 'community'; communityId: string }
  | { kind: 'directory' }
  | { kind: 'missing' };
export type AppRoute = PublicRoute | { kind: 'app' } | { kind: 'admin' };
