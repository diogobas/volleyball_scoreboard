import {
  Checkbox,
  FormControl,
  FormControlLabel,
  FormGroup,
  FormLabel,
  TextField,
} from '@mui/material';
import { playerPositions, playerSexes } from '../../../game/playerProfile';

type Props = {
  sex?: string | null;
  positions: string[];
  disabled: boolean;
  onSexChange: (sex: string | null) => void;
  onPositionsChange: (positions: string[]) => void;
};

export const PlayerProfileFields = ({
  sex,
  positions,
  disabled,
  onSexChange,
  onPositionsChange,
}: Props) => (
  <>
    <TextField
      select
      label="Sex"
      value={sex ?? ''}
      disabled={disabled}
      slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
      onChange={(event) => onSexChange(event.target.value || null)}
    >
      <option value="">Not specified</option>
      {playerSexes.map((item) => (
        <option key={item.id} value={item.id}>
          {item.label}
        </option>
      ))}
    </TextField>
    <FormControl component="fieldset" disabled={disabled}>
      <FormLabel component="legend">Preferred positions</FormLabel>
      <FormGroup>
        {playerPositions.map((position) => (
          <FormControlLabel
            key={position.id}
            label={position.label}
            control={
              <Checkbox
                checked={positions.includes(position.id)}
                onChange={(_, checked) =>
                  onPositionsChange(
                    checked
                      ? [...positions, position.id]
                      : positions.filter((code) => code !== position.id),
                  )
                }
              />
            }
          />
        ))}
      </FormGroup>
    </FormControl>
  </>
);
