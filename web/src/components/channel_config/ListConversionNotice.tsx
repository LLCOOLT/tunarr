import { getApiChannelsByIdScheduleOptions } from '@/generated/@tanstack/react-query.gen.ts';
import { getApiErrorMessage } from '@/helpers/apiError.ts';
import { useRestoreChannelListLineup } from '@/hooks/useRestoreChannelListLineup.ts';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Paper,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useSnackbar } from 'notistack';
import { useState } from 'react';

type Props = {
  channelId: string;
};

/**
 * Shown on a channel whose program list Tunarr turned into a TV-style
 * schedule, with the action that puts the original list back
 * (docs/configure/scheduling/tv-style-channels.md).
 */
export function ListConversionNotice({ channelId }: Props) {
  const { t } = useLingui();
  const snackbar = useSnackbar();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { data: channelSchedule } = useQuery(
    getApiChannelsByIdScheduleOptions({ path: { id: channelId } }),
  );
  const restoreList = useRestoreChannelListLineup({
    onSuccess: () => {
      snackbar.enqueueSnackbar(t`Original program list restored`, {
        variant: 'success',
      });
    },
    onError: (error) => {
      const message = getApiErrorMessage(error) ?? error.message;
      snackbar.enqueueSnackbar(
        t`Error restoring the program list. ${message}`,
        { variant: 'error' },
      );
    },
  });

  const listConversion = channelSchedule?.listConversion;
  if (!listConversion) {
    return null;
  }

  const convertedOn = dayjs(listConversion.convertedAt).format('LL');

  return (
    <>
      <Alert
        sx={{ mb: 2 }}
        severity="info"
        component={Paper}
        elevation={1}
        action={
          <Button
            color="inherit"
            size="small"
            disabled={restoreList.isPending}
            onClick={() => setConfirmOpen(true)}
          >
            <Trans>Restore the original program list</Trans>
          </Button>
        }
      >
        <Trans>
          Tunarr turned this channel's program list into a TV-style schedule on{' '}
          {convertedOn}, so new episodes and movies keep reaching it as your
          library grows.
        </Trans>
      </Alert>
      <Dialog open={confirmOpen} onClose={() => setConfirmOpen(false)}>
        <DialogTitle>
          <Trans>Restore the original program list?</Trans>
        </DialogTitle>
        <DialogContent>
          <DialogContentText>
            <Trans>
              The channel goes back to the exact program list it had before it
              was made TV-style, and its current schedule is replaced. Tunarr
              will not convert it again.
            </Trans>
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmOpen(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            variant="contained"
            onClick={() => {
              setConfirmOpen(false);
              restoreList.mutate({ path: { id: channelId } });
            }}
          >
            <Trans>Restore</Trans>
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
