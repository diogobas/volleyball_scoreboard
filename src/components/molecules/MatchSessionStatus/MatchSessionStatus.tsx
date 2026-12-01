import { Alert, Box, Button, Typography } from '@mui/material';

export interface MatchSessionStatusProps {
  error: boolean;
  errorDetail?: string;
  onRetry: () => void;
}

export const MatchSessionStatus = ({ error, errorDetail, onRetry }: MatchSessionStatusProps) =>
  error ? (
    <Box component="main" className="app">
      <Alert severity="error">
        The saved match could not be loaded. Existing data has been kept. Close other app tabs and
        retry. Do not clear app data.
      </Alert>
      {errorDetail && (
        <Typography variant="body2" sx={{ mx: 2, mt: 1 }}>
          {errorDetail}
        </Typography>
      )}
      <Button onClick={onRetry}>Retry</Button>
    </Box>
  ) : (
    <Box component="main" className="app" role="status">
      <Typography>Loading saved match…</Typography>
    </Box>
  );
