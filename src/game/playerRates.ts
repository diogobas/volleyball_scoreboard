const format = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
export const percentageRate = (value: number | null | undefined) =>
  typeof value === 'number' ? format.format(value) : '—';

export const percentage = (part: number | null | undefined, total: number | null | undefined) => {
  return typeof part === 'number' &&
    typeof total === 'number' &&
    Number.isInteger(part) &&
    part >= 0 &&
    Number.isInteger(total) &&
    total > 0
    ? percentageRate(part / total)
    : '—';
};

const pointAverageFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
export const pointAverage = (value: number | null) =>
  typeof value === 'number' ? pointAverageFormat.format(value) : '—';
