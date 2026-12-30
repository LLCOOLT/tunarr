import { RouterButtonLink } from '@/components/base/RouterButtonLink';
import { GuideSourceDialog } from '@/components/guide-mirror/GuideSourceDialog';
import { MirrorPreview } from '@/components/guide-mirror/MirrorPreview';
import { PageHeader } from '@/components/ui/PageHeader';
import { getApiErrorMessage } from '@/helpers/apiError.ts';
import {
  useCreateGuideMirror,
  useGuideSourceChannels,
  useGuideSources,
  useMirrorPreview,
  useRefreshGuideSource,
} from '@/hooks/useGuideMirrors.ts';
import { Trans, useLingui } from '@lingui/react/macro';
import { Add, ArrowBack, Refresh } from '@mui/icons-material';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  List,
  ListItemAvatar,
  ListItemButton,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  Step,
  StepLabel,
  Stepper,
  TextField,
  Typography,
} from '@mui/material';
import { useNavigate } from '@tanstack/react-router';
import type {
  GuideSource,
  GuideSourceChannel,
  MirrorOptions,
} from '@tunarr/types/api';
import dayjs from 'dayjs';
import { useState } from 'react';

const DefaultOptions: MirrorOptions = {
  keepInSync: true,
  timeBasis: 'absolute',
  exactEpisodes: true,
  fallback: { type: 'flex' },
  overrides: {},
};

function SourceStatus({ source }: { source: GuideSource }) {
  const { t } = useLingui();
  return (
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
      {source.experimental ? (
        <Chip size="small" color="warning" label={t`Experimental`} />
      ) : null}
      <Typography variant="body2" color="text.secondary">
        {source.lastRefreshedAt
          ? t`${source.channelCount} channels · refreshed ${dayjs(source.lastRefreshedAt).fromNow()}`
          : t`Not loaded yet`}
      </Typography>
    </Stack>
  );
}

/**
 * Copy a cable channel: pick a guide source and one of its channels, check
 * how its listings match the library, and create a channel that airs the
 * same lineup.
 */
export function CopyCableChannelPage() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const sources = useGuideSources();
  const refresh = useRefreshGuideSource();
  const createMirror = useCreateGuideMirror();
  const [addOpen, setAddOpen] = useState(false);
  const [sourceId, setSourceId] = useState<string | undefined>();
  const [channelQuery, setChannelQuery] = useState('');
  const [sourceChannel, setSourceChannel] = useState<
    GuideSourceChannel | undefined
  >();
  const [options, setOptions] = useState<MirrorOptions>(DefaultOptions);
  const [channelName, setChannelName] = useState('');
  const [channelNumber, setChannelNumber] = useState('');
  const [createError, setCreateError] = useState<string | undefined>();

  const source = sources.data?.find((s) => s.id === sourceId);
  const channels = useGuideSourceChannels(sourceId, channelQuery);
  const preview = useMirrorPreview(
    sourceId && sourceChannel
      ? { sourceId, sourceChannelId: sourceChannel.id, options }
      : null,
  );

  const step = !source ? 0 : !sourceChannel ? 1 : 2;

  const pickChannel = (channel: GuideSourceChannel) => {
    setSourceChannel(channel);
    setChannelName(channel.name);
    setChannelNumber(channel.number?.replace(/\D.*$/, '') ?? '');
    setOptions(DefaultOptions);
    setCreateError(undefined);
  };

  const create = () => {
    if (!sourceId || !sourceChannel) {
      return;
    }
    const number = Number.parseInt(channelNumber, 10);
    setCreateError(undefined);
    createMirror.mutate(
      {
        sourceId,
        sourceChannelId: sourceChannel.id,
        options,
        channel: {
          name: channelName.trim() || sourceChannel.name,
          number: Number.isFinite(number) && number > 0 ? number : undefined,
        },
      },
      {
        onSuccess: ({ channelId }) => {
          navigate({
            to: '/channels/$channelId',
            params: { channelId },
          }).catch(console.error);
        },
        onError: (err) =>
          setCreateError(
            getApiErrorMessage(err) ?? t`The channel could not be created`,
          ),
      },
    );
  };

  return (
    <Box>
      <PageHeader
        title={<Trans>Copy a cable channel</Trans>}
        subtitle={
          <Trans>
            Pick a real channel from a TV guide. Tunarr matches what it airs to
            your library and builds a channel that follows the same weekly
            lineup.
          </Trans>
        }
        actions={
          <RouterButtonLink
            to="/channels"
            variant="outlined"
            startIcon={<ArrowBack />}
          >
            <Trans>Channels</Trans>
          </RouterButtonLink>
        }
      />

      <Stepper activeStep={step} sx={{ mb: 3 }}>
        <Step>
          <StepLabel>{t`Guide source`}</StepLabel>
        </Step>
        <Step>
          <StepLabel>{t`Channel`}</StepLabel>
        </Step>
        <Step>
          <StepLabel>{t`Review and create`}</StepLabel>
        </Step>
      </Stepper>

      <Stack spacing={3}>
        <Paper sx={{ p: 2 }}>
          <Stack spacing={2}>
            <Typography variant="h6">
              <Trans>1. Guide source</Trans>
            </Typography>
            {sources.isLoading ? <CircularProgress size={24} /> : null}
            {sources.error ? (
              <Alert severity="error">
                {getApiErrorMessage(sources.error) ??
                  t`The guide sources could not be loaded`}
              </Alert>
            ) : null}
            <Stack direction="row" spacing={1} alignItems="flex-start">
              <TextField
                select
                label={t`Source`}
                value={sourceId ?? ''}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  setSourceChannel(undefined);
                  setChannelQuery('');
                }}
                sx={{ minWidth: 280 }}
                helperText={
                  (sources.data ?? []).length === 0
                    ? t`Add a source to begin`
                    : undefined
                }
              >
                {(sources.data ?? []).map((s) => (
                  <MenuItem key={s.id} value={s.id}>
                    {s.name}
                  </MenuItem>
                ))}
              </TextField>
              <Button
                variant="outlined"
                startIcon={<Add />}
                onClick={() => setAddOpen(true)}
                sx={{ mt: 1 }}
              >
                <Trans>Add source</Trans>
              </Button>
              {source ? (
                <Button
                  startIcon={<Refresh />}
                  disabled={refresh.isPending}
                  onClick={() => refresh.mutate(source.id)}
                  sx={{ mt: 1 }}
                >
                  <Trans>Refresh</Trans>
                </Button>
              ) : null}
            </Stack>
            {source ? <SourceStatus source={source} /> : null}
            {source?.lastRefreshError ? (
              <Alert severity="error">
                <Trans>The last refresh failed:</Trans>{' '}
                {source.lastRefreshError}
              </Alert>
            ) : null}
          </Stack>
        </Paper>

        {source ? (
          <Paper sx={{ p: 2 }}>
            <Stack spacing={2}>
              <Typography variant="h6">
                <Trans>2. Channel</Trans>
              </Typography>
              {sourceChannel ? (
                <Stack direction="row" spacing={2} alignItems="center">
                  <Avatar src={sourceChannel.icon} variant="rounded">
                    {sourceChannel.name.slice(0, 1)}
                  </Avatar>
                  <Typography sx={{ flex: 1 }}>
                    {sourceChannel.number ? `${sourceChannel.number} · ` : ''}
                    {sourceChannel.name}
                  </Typography>
                  <Button onClick={() => setSourceChannel(undefined)}>
                    <Trans>Change</Trans>
                  </Button>
                </Stack>
              ) : (
                <>
                  <TextField
                    label={t`Search by name or number`}
                    value={channelQuery}
                    onChange={(e) => setChannelQuery(e.target.value)}
                    autoFocus
                  />
                  {channels.isLoading ? <CircularProgress size={24} /> : null}
                  <List dense sx={{ maxHeight: 420, overflow: 'auto' }}>
                    {(channels.data ?? []).slice(0, 200).map((channel) => (
                      <ListItemButton
                        key={channel.id}
                        onClick={() => pickChannel(channel)}
                      >
                        <ListItemAvatar>
                          <Avatar src={channel.icon} variant="rounded">
                            {channel.name.slice(0, 1)}
                          </Avatar>
                        </ListItemAvatar>
                        <ListItemText
                          primary={
                            channel.number
                              ? `${channel.number} · ${channel.name}`
                              : channel.name
                          }
                          secondary={
                            channel.airingCount !== undefined
                              ? t`${channel.airingCount} listings`
                              : channel.callSign
                          }
                        />
                      </ListItemButton>
                    ))}
                  </List>
                  {channels.data?.length === 0 ? (
                    <Typography color="text.secondary">
                      <Trans>No channels match.</Trans>
                    </Typography>
                  ) : null}
                </>
              )}
            </Stack>
          </Paper>
        ) : null}

        {source && sourceChannel ? (
          <Paper sx={{ p: 2 }}>
            <Stack spacing={2}>
              <Typography variant="h6">
                <Trans>3. Review and create</Trans>
              </Typography>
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
              />
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  label={t`Channel name`}
                  value={channelName}
                  onChange={(e) => setChannelName(e.target.value)}
                  sx={{ flex: 1 }}
                />
                <TextField
                  label={t`Channel number`}
                  value={channelNumber}
                  onChange={(e) =>
                    setChannelNumber(e.target.value.replace(/\D/g, ''))
                  }
                  helperText={t`Empty takes the next free number`}
                  sx={{ width: { sm: 200 } }}
                />
              </Stack>
              {createError ? (
                <Alert severity="error">{createError}</Alert>
              ) : null}
              <Box>
                <Button
                  variant="contained"
                  onClick={create}
                  disabled={
                    createMirror.isPending ||
                    !preview.data ||
                    preview.data.slots.length === 0
                  }
                >
                  {createMirror.isPending ? (
                    <Trans>Creating…</Trans>
                  ) : (
                    <Trans>Create channel</Trans>
                  )}
                </Button>
              </Box>
            </Stack>
          </Paper>
        ) : null}
      </Stack>

      <GuideSourceDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={(created) => {
          setAddOpen(false);
          setSourceId(created.id);
          setSourceChannel(undefined);
        }}
      />
    </Box>
  );
}
