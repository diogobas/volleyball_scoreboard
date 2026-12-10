import { percentageRate, pointAverage } from '../game/playerRates';
import type { SeasonPlayerProfile } from '../remote/models';

type Statistics = Pick<
  SeasonPlayerProfile['statistics'],
  'set_win_rate' | 'points_per_set' | 'points' | 'matches' | 'wins'
>;

export const playerStatisticsColumns = [
  {
    key: 'points_per_set',
    label: 'Points per set',
    description:
      'Average individual points per competitive set played with a recorded lineup. Competitive sets count toward the match result. A dash means no eligible sets were recorded.',
  },
  {
    key: 'points',
    label: 'Total points',
    description:
      'All individual points recorded in the season, including training and historical totals.',
  },
  {
    key: 'matches',
    label: 'Matches played',
    description: 'Number of matches in which the player had recorded participation.',
  },
  {
    key: 'matchWinRate',
    label: 'Match win rate',
    description:
      'Wins divided by matches played. A win counts when the player represented only the winning team in competitive sets.',
  },
  {
    key: 'set_win_rate',
    label: 'Set win rate',
    description:
      'Competitive sets won divided by competitive sets played with a recorded winner and lineup. Competitive sets count toward the match result. A dash means no eligible sets were recorded.',
  },
] as const;

export type PlayerStatisticsColumn = (typeof playerStatisticsColumns)[number]['key'];

export const playerStatisticValue = (stats: Statistics, column: PlayerStatisticsColumn) => {
  if (column === 'matchWinRate') return stats.matches > 0 ? stats.wins / stats.matches : null;
  return stats[column] ?? null;
};

export const formatPlayerStatistic = (stats: Statistics, column: PlayerStatisticsColumn) => {
  const value = playerStatisticValue(stats, column);
  switch (column) {
    case 'set_win_rate':
    case 'matchWinRate':
      return percentageRate(value);
    case 'points_per_set':
      return pointAverage(value);
    default:
      return value ?? '—';
  }
};
