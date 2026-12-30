import { getApiErrorMessage } from '@/helpers/apiError.ts';
import {
  useCreateGuideSource,
  usePlexGuideLineups,
  useUploadGuideFile,
} from '@/hooks/useGuideMirrors.ts';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import type { GuideSource } from '@tunarr/types/api';
import { useState } from 'react';
import { getApiMediaSourcesOptions } from '../../generated/@tanstack/react-query.gen.ts';

type Kind = 'url' | 'file' | 'plex';

type Props = {
  open: boolean;
  onClose: () => void;
  onCreated: (source: GuideSource) => void;
};

/** Adds a guide source: an XMLTV URL, an XMLTV file, or Plex's guide. */
export function GuideSourceDialog({ open, onClose, onCreated }: Props) {
  const { t } = useLingui();
  const [kind, setKind] = useState<Kind>('url');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState<File | undefined>();
  const [refreshHours, setRefreshHours] = useState(24);
  const [mediaSourceId, setMediaSourceId] = useState('');
  const [country, setCountry] = useState('usa');
  const [postalCode, setPostalCode] = useState('');
  const [lineupQuery, setLineupQuery] = useState<{
    mediaSourceId: string;
    country: string;
    postalCode: string;
  } | null>(null);
  const [lineupId, setLineupId] = useState('');
  const [error, setError] = useState<string | undefined>();

  const mediaSources = useQuery({
    ...getApiMediaSourcesOptions(),
    enabled: open,
  });
  const plexSources = (mediaSources.data ?? []).filter(
    (s) => s.type === 'plex',
  );
  const lineups = usePlexGuideLineups(lineupQuery);
  const create = useCreateGuideSource();
  const upload = useUploadGuideFile();
  const busy = create.isPending || upload.isPending;

  const reset = () => {
    setName('');
    setUrl('');
    setFile(undefined);
    setLineupQuery(null);
    setLineupId('');
    setError(undefined);
  };

  const close = () => {
    reset();
    onClose();
  };

  const fail = (err: unknown, fallback: string) =>
    setError(getApiErrorMessage(err) ?? fallback);

  const submit = async () => {
    setError(undefined);
    const sourceName = name.trim();
    try {
      switch (kind) {
        case 'url': {
          const source = await create.mutateAsync({
            name: sourceName || t`XMLTV guide`,
            config: { type: 'xmltv', url: url.trim() },
            refreshHours,
          });
          onCreated(source);
          break;
        }
        case 'file': {
          if (!file) {
            return;
          }
          const created = await create.mutateAsync({
            name: sourceName || file.name,
            config: { type: 'xmltv' },
            refreshHours,
          });
          const source = await upload.mutateAsync({
            sourceId: created.id,
            file,
          });
          onCreated(source);
          break;
        }
        case 'plex': {
          const lineup = lineups.data?.find((l) => l.id === lineupId);
          const source = await create.mutateAsync({
            name: sourceName || lineup?.title || t`Plex guide`,
            config: {
              type: 'plex',
              mediaSourceId,
              country,
              postalCode: postalCode.trim(),
              lineupId,
              lineupTitle: lineup?.title,
            },
            refreshHours,
          });
          onCreated(source);
          break;
        }
      }
      reset();
    } catch (err) {
      fail(err, t`The guide source could not be added`);
    }
  };

  const canSubmit = (() => {
    switch (kind) {
      case 'url':
        return URL.canParse(url.trim());
      case 'file':
        return file !== undefined;
      case 'plex':
        return lineupId.length > 0;
    }
  })();

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>
        <Trans>Add a guide source</Trans>
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Tabs
            value={kind}
            onChange={(_, value: Kind) => {
              setKind(value);
              setError(undefined);
            }}
          >
            <Tab value="url" label={t`XMLTV URL`} />
            <Tab value="file" label={t`XMLTV file`} />
            <Tab
              value="plex"
              label={
                <Stack direction="row" spacing={1} alignItems="center">
                  <span>{t`Plex`}</span>
                  <Chip size="small" color="warning" label={t`Experimental`} />
                </Stack>
              }
            />
          </Tabs>

          <TextField
            label={t`Name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            helperText={t`Optional. Shown when picking a source.`}
          />

          {kind === 'url' ? (
            <>
              <Typography variant="body2" color="text.secondary">
                <Trans>
                  A listings file your provider, an EPG grabber (for example
                  Schedules Direct through tv_grab_zz_sdjson) or iptv-org/epg
                  publishes. Plain or gzipped.
                </Trans>
              </Typography>
              <TextField
                label={t`XMLTV URL`}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/guide.xml.gz"
              />
            </>
          ) : null}

          {kind === 'file' ? (
            <Stack spacing={1}>
              <Typography variant="body2" color="text.secondary">
                <Trans>
                  Upload an XMLTV file (.xml or .xml.gz). Upload it again to
                  update the listings.
                </Trans>
              </Typography>
              <Button variant="outlined" component="label">
                {file ? file.name : <Trans>Choose file</Trans>}
                <input
                  hidden
                  type="file"
                  accept=".xml,.gz,.xmltv,application/xml,text/xml,application/gzip"
                  aria-label={t`XMLTV file`}
                  onChange={(e) => setFile(e.target.files?.[0])}
                />
              </Button>
            </Stack>
          ) : null}

          {kind === 'plex' ? (
            <Stack spacing={2}>
              <Alert severity="warning">
                <Trans>
                  Plex's guide service is undocumented. Tunarr reads it the way
                  Plex's own apps appear to, through your Plex server's sign-in,
                  but this could not be tested against Plex and may stop
                  working.
                </Trans>
              </Alert>
              <TextField
                select
                label={t`Plex server`}
                value={mediaSourceId}
                onChange={(e) => setMediaSourceId(e.target.value)}
                helperText={
                  plexSources.length === 0
                    ? t`Add a Plex media source first`
                    : undefined
                }
              >
                {plexSources.map((source) => (
                  <MenuItem key={source.id} value={source.id}>
                    {source.name}
                  </MenuItem>
                ))}
              </TextField>
              <Stack direction="row" spacing={1}>
                <TextField
                  label={t`Country`}
                  value={country}
                  onChange={(e) => setCountry(e.target.value.toLowerCase())}
                  helperText={t`Three letters, e.g. usa, can, gbr`}
                  slotProps={{ htmlInput: { maxLength: 3 } }}
                  sx={{ width: 140 }}
                />
                <TextField
                  label={t`Postal code`}
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  sx={{ flex: 1 }}
                />
                <Button
                  variant="outlined"
                  disabled={
                    !mediaSourceId ||
                    country.length !== 3 ||
                    postalCode.trim().length === 0
                  }
                  onClick={() => {
                    setLineupId('');
                    setLineupQuery({
                      mediaSourceId,
                      country,
                      postalCode: postalCode.trim(),
                    });
                  }}
                >
                  <Trans>Find lineups</Trans>
                </Button>
              </Stack>
              {lineups.error ? (
                <Alert severity="error">
                  {getApiErrorMessage(lineups.error) ??
                    t`Plex did not return lineups`}
                </Alert>
              ) : null}
              {lineups.data ? (
                <TextField
                  select
                  label={t`Lineup`}
                  value={lineupId}
                  onChange={(e) => setLineupId(e.target.value)}
                  helperText={
                    lineups.data.length === 0
                      ? t`No lineups for that postal code`
                      : undefined
                  }
                >
                  {lineups.data.map((lineup) => (
                    <MenuItem key={lineup.id} value={lineup.id}>
                      {lineup.title}
                      {lineup.location ? ` · ${lineup.location}` : ''}
                    </MenuItem>
                  ))}
                </TextField>
              ) : null}
            </Stack>
          ) : null}

          <TextField
            type="number"
            label={t`Refresh every (hours)`}
            value={refreshHours}
            onChange={(e) =>
              setRefreshHours(
                Math.min(168, Math.max(1, Number(e.target.value) || 24)),
              )
            }
            disabled={kind === 'file'}
            helperText={
              kind === 'file'
                ? t`An uploaded file changes only when you upload it again`
                : undefined
            }
          />

          {error ? <Alert severity="error">{error}</Alert> : null}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="contained"
          disabled={!canSubmit || busy}
          onClick={() => {
            submit().catch(console.error);
          }}
        >
          {busy ? <Trans>Loading listings…</Trans> : <Trans>Add source</Trans>}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
