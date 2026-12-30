import { getApiErrorMessage } from '@/helpers/apiError.ts';
import {
  useChannelGuideMirror,
  useDeleteGuideMirror,
  useMirrorPreview,
  useResyncGuideMirror,
  useUpdateGuideMirror,
} from '@/hooks/useGuideMirrors.ts';
import { Trans, useLingui } from '@lingui/react/macro';
import { LinkOff, Sync, Tune } from '@mui/icons-material';
import {
  Alert,
  Button,
  Card,
  CardActions,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  Switch,
  Typography,
} from '@mui/material';
import type { GuideMirror, MirrorOptions } from '@tunarr/types/api';
import dayjs from 'dayjs';
import { useSnackbar } from 'notistack';
import { useState } from 'react';
import { MirrorPreview } from './MirrorPreview.tsx';

function EditMatchesDialog({
  mirror,
  onClose,
}: {
  mirror: GuideMirror;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [options, setOptions] = useState<MirrorOptions>(mirror.options);
  const preview = useMirrorPreview({
    sourceId: mirror.sourceId,
    sourceChannelId: mirror.sourceChannelId,
    options,
  });
  const update = useUpdateGuideMirror();
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="lg">
      <DialogTitle>
        <Trans>Matches for {mirror.sourceChannelName}</Trans>
      </DialogTitle>
      <DialogContent>
        <MirrorPreview
          preview={preview.data}
          loading={preview.isFetching}
          error={
            preview.error
              ? (getApiErrorMessage(preview.error) ??
                t`The preview could not be built`)
              : undefined
          }
          options={options}
          onOptionsChange={setOptions}
          disabled={update.isPending}
        />
        {update.error ? (
          <Alert severity="error" sx={{ mt: 2 }}>
            {getApiErrorMessage(update.error) ??
              t`The mirror could not be saved`}
          </Alert>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="contained"
          disabled={update.isPending}
          onClick={() =>
            update.mutate(
              { mirrorId: mirror.id, options },
              { onSuccess: onClose },
            )
          }
        >
          {update.isPending ? (
            <Trans>Rebuilding…</Trans>
          ) : (
            <Trans>Save and rebuild</Trans>
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * On a channel that copies a cable channel: where its guide comes from, when
 * it last rebuilt, and the controls to resync, edit matches or unlink.
 * Renders nothing for any other channel.
 */
export function ChannelMirrorCard({ channelId }: { channelId: string }) {
  const { t } = useLingui();
  const snackbar = useSnackbar();
  const { data: mirror } = useChannelGuideMirror(channelId);
  const resync = useResyncGuideMirror();
  const update = useUpdateGuideMirror();
  const unlink = useDeleteGuideMirror();
  const [editing, setEditing] = useState(false);

  if (!mirror) {
    return null;
  }

  const sourceName = mirror.sourceName ?? t`a guide source`;
  const synced = mirror.lastSyncedAt
    ? dayjs(mirror.lastSyncedAt).fromNow()
    : t`never`;

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1}>
          <Typography variant="h6">
            <Trans>Copies a cable channel</Trans>
          </Typography>
          <Typography variant="body2">
            <Trans>
              Follows <strong>{mirror.sourceChannelName}</strong> from{' '}
              {sourceName}. Last rebuilt {synced}.
            </Trans>
          </Typography>
          {mirror.lastSyncError ? (
            <Alert severity="error">
              <Trans>The last rebuild failed:</Trans> {mirror.lastSyncError}
            </Alert>
          ) : null}
          <FormControlLabel
            control={
              <Switch
                checked={mirror.options.keepInSync}
                disabled={update.isPending}
                onChange={(e) =>
                  update.mutate({
                    mirrorId: mirror.id,
                    options: {
                      ...mirror.options,
                      keepInSync: e.target.checked,
                    },
                  })
                }
              />
            }
            label={t`Rebuild when the guide source refreshes`}
          />
        </Stack>
      </CardContent>
      <CardActions>
        <Button
          startIcon={<Sync />}
          disabled={resync.isPending}
          onClick={() =>
            resync.mutate(mirror.id, {
              onSuccess: (summary) =>
                snackbar.enqueueSnackbar({
                  variant: 'success',
                  message: t`Rebuilt ${summary.slotCount} slots`,
                }),
              onError: (err) =>
                snackbar.enqueueSnackbar({
                  variant: 'error',
                  message:
                    getApiErrorMessage(err) ?? t`The rebuild did not finish`,
                }),
            })
          }
        >
          {resync.isPending ? (
            <Trans>Rebuilding…</Trans>
          ) : (
            <Trans>Resync now</Trans>
          )}
        </Button>
        <Button startIcon={<Tune />} onClick={() => setEditing(true)}>
          <Trans>Edit matches</Trans>
        </Button>
        <Button
          color="warning"
          startIcon={<LinkOff />}
          disabled={unlink.isPending}
          onClick={() => unlink.mutate(mirror.id)}
        >
          <Trans>Stop copying</Trans>
        </Button>
      </CardActions>
      {editing ? (
        <EditMatchesDialog mirror={mirror} onClose={() => setEditing(false)} />
      ) : null}
    </Card>
  );
}
