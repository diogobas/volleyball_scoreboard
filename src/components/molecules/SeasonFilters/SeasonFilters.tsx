import { TextField } from '@mui/material';
import type { SeasonCatalog } from '../../../remote/models';

export const SeasonFilters = ({
  catalog,
  onChange,
  disabled = false,
}: {
  catalog: SeasonCatalog;
  onChange: (seasonId: string) => void;
  disabled?: boolean;
}) => {
  if (!catalog.options.length) return null;
  return (
    <TextField
      select
      size="small"
      label="Season"
      value={catalog.selection?.id ?? ''}
      disabled={disabled}
      sx={{ minWidth: 180 }}
      slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
      onChange={(event) => onChange(event.target.value)}
    >
      {!catalog.selection && (
        <option value="" disabled>
          Choose a season
        </option>
      )}
      {catalog.options.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </TextField>
  );
};
