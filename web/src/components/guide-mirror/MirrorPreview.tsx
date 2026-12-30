import { Trans, useLingui } from '@lingui/react/macro';
import { ExpandMore } from '@mui/icons-material';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Chip,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import type {
  MirrorOptions,
  MirrorPreviewResponse,
  MirrorSlotPreview,
  MirrorTitle,
} from '@tunarr/types/api';
import dayjs from 'dayjs';
import { useMemo } from 'react';
import {
  getApiCustomShowsOptions,
  getApiSmartCollectionsOptions,
} from '../../generated/@tanstack/react-query.gen.ts';
import { DataTable } from '../ui/table/DataTable.tsx';
import {
  createAppColumnHelper,
  useTunarrTable,
} from '../ui/table/tunarrTable.ts';
import { useStoreBackedTableSettings } from '../ui/table/useStoreBackedTableSettings.ts';
import type { MirrorTargetChoices } from './MirrorTargetSelect.tsx';
import { MirrorTargetSelect } from './MirrorTargetSelect.tsx';
import type { ConfidenceLevel } from './mirrorTargets.ts';
import {
  asFallback,
  confidenceLevel,
  formatDuration,
  formatWeekOffset,
  withOverride,
} from './mirrorTargets.ts';

type Props = {
  preview: MirrorPreviewResponse | undefined;
  loading: boolean;
  error: string | undefined;
  options: MirrorOptions;
  onOptionsChange: (options: MirrorOptions) => void;
  disabled?: boolean;
};

function ConfidenceChip({ title }: { title: MirrorTitle }) {
  const { t } = useLingui();
  const level = confidenceLevel(title.resolved);
  const color: Record<
    ConfidenceLevel,
    'success' | 'info' | 'warning' | 'default'
  > = {
    high: 'success',
    medium: 'info',
    low: 'warning',
    none: 'default',
  };
  const label = (() => {
    switch (title.resolved.source) {
      case 'override':
        return t`Your choice`;
      case 'fallback':
        return t`Not in library`;
      case 'auto':
        return t`${Math.round(title.resolved.confidence * 100)}% match`;
    }
  })();
  return <Chip size="small" color={color[level]} label={label} />;
}

const titleColumns = createAppColumnHelper<MirrorTitle>();
const slotColumns = createAppColumnHelper<MirrorSlotPreview>();

type TitlesTableProps = {
  titles: MirrorTitle[];
  options: MirrorOptions;
  onOptionsChange: (options: MirrorOptions) => void;
  choices: Omit<MirrorTargetChoices, 'candidates'>;
  disabled?: boolean;
};

function TitlesTable({
  titles,
  options,
  onOptionsChange,
  choices,
  disabled,
}: TitlesTableProps) {
  const { t } = useLingui();
  const tableState = useStoreBackedTableSettings('GuideMirrorTitles', {
    pagination: { pageIndex: 0, pageSize: 25 },
  });
  const columns = useMemo(
    () =>
      titleColumns.columns([
        titleColumns.accessor('title', {
          header: t`Listed title`,
          cell: ({ row: { original } }) => (
            <Stack>
              <Typography variant="body2">{original.title}</Typography>
              {original.categories.length > 0 ? (
                <Typography variant="caption" color="text.secondary">
                  {original.categories.slice(0, 3).join(', ')}
                </Typography>
              ) : null}
            </Stack>
          ),
        }),
        titleColumns.accessor('airingCount', {
          header: t`Airings`,
          meta: { numeric: true },
        }),
        titleColumns.accessor((row) => row.resolved.confidence, {
          id: 'match',
          header: t`Match`,
          cell: ({ row: { original } }) => <ConfidenceChip title={original} />,
        }),
        titleColumns.display({
          id: 'plays',
          header: t`Plays`,
          cell: ({ row: { original } }) => (
            <MirrorTargetSelect
              label={t`Plays`}
              value={options.overrides[original.key]}
              automaticLabel={
                original.autoMatch
                  ? t`Automatic: ${original.autoMatch.label}`
                  : t`Automatic: fallback`
              }
              candidates={original.candidates}
              {...choices}
              disabled={disabled}
              onChange={(target) =>
                onOptionsChange(
                  withOverride(options, original.key, target ?? null),
                )
              }
            />
          ),
        }),
      ]),
    [t, options, onOptionsChange, choices, disabled],
  );
  const table = useTunarrTable({
    columns,
    data: titles,
    getRowId: (title) => title.key,
    ...tableState,
  });
  return <DataTable table={table} aria-label={t`Listed titles`} />;
}

function SlotsTable({ slots }: { slots: MirrorSlotPreview[] }) {
  const { t } = useLingui();
  const tableState = useStoreBackedTableSettings('GuideMirrorSlots', {
    pagination: { pageIndex: 0, pageSize: 25 },
  });
  const columns = useMemo(
    () =>
      slotColumns.columns([
        slotColumns.accessor('startTime', {
          header: t`Starts`,
          cell: ({ row: { original } }) => formatWeekOffset(original.startTime),
        }),
        slotColumns.accessor('durationMs', {
          header: t`Length`,
          cell: ({ row: { original } }) => formatDuration(original.durationMs),
        }),
        slotColumns.accessor('label', {
          header: t`Plays`,
          cell: ({ row: { original } }) => (
            <Stack direction="row" spacing={1}>
              <span>{original.label}</span>
              {original.pinned ? (
                <Tooltip title={t`Plays the exact episode or movie listed`}>
                  <Chip size="small" label={t`listed`} />
                </Tooltip>
              ) : null}
              {original.filled ? (
                <Tooltip
                  title={t`Copied from another day to fill a gap in the guide`}
                >
                  <Chip size="small" variant="outlined" label={t`filled`} />
                </Tooltip>
              ) : null}
            </Stack>
          ),
        }),
      ]),
    [t],
  );
  const table = useTunarrTable({
    columns,
    data: slots,
    getRowId: (slot) => String(slot.startTime),
    ...tableState,
  });
  return <DataTable table={table} aria-label={t`Weekly slots`} />;
}

/**
 * A mirror's options and what they produce: each listed title and what it
 * will air, with a picker to change it, and the weekly slots.
 */
export function MirrorPreview({
  preview,
  loading,
  error,
  options,
  onOptionsChange,
  disabled,
}: Props) {
  const { t } = useLingui();
  const customShows = useQuery(getApiCustomShowsOptions());
  const smartCollections = useQuery(getApiSmartCollectionsOptions());
  // Stable between renders, so the titles table keeps its columns.
  const choices = useMemo<Omit<MirrorTargetChoices, 'candidates'>>(
    () => ({
      customShows: (customShows.data ?? []).filter(
        (c) => c.schedulableContentCount > 0,
      ),
      smartCollections: smartCollections.data ?? [],
    }),
    [customShows.data, smartCollections.data],
  );
  const fallbackCandidates = preview?.suggestedFallback
    ? [preview.suggestedFallback]
    : [];
  const suggestion = preview?.suggestedFallback?.label;
  const set = (patch: Partial<MirrorOptions>) =>
    onOptionsChange({ ...options, ...patch });
  const weekdays = [0, 1, 2, 3, 4, 5, 6].map((d) =>
    dayjs().day(d).format('dddd'),
  );

  return (
    <Stack spacing={2}>
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        spacing={2}
        alignItems={{ md: 'center' }}
      >
        <FormControlLabel
          control={
            <Switch
              checked={options.keepInSync}
              onChange={(e) => set({ keepInSync: e.target.checked })}
              disabled={disabled}
            />
          }
          label={t`Keep in sync with the guide`}
        />
        <FormControlLabel
          control={
            <Switch
              checked={options.exactEpisodes}
              onChange={(e) => set({ exactEpisodes: e.target.checked })}
              disabled={disabled}
            />
          }
          label={t`Air the listed episode when I have it`}
        />
        <TextField
          select
          size="small"
          label={t`Times`}
          value={options.timeBasis}
          onChange={(e) =>
            set({
              timeBasis: e.target.value === 'listed' ? 'listed' : 'absolute',
            })
          }
          disabled={disabled}
          sx={{ minWidth: 260 }}
        >
          <MenuItem value="absolute">{t`Same moment, my time zone`}</MenuItem>
          <MenuItem value="listed">{t`Same clock time as listed`}</MenuItem>
        </TextField>
      </Stack>

      <MirrorTargetSelect
        label={t`When a show is not in my library, play`}
        value={options.fallback}
        allowMovies={false}
        candidates={fallbackCandidates}
        {...choices}
        disabled={disabled}
        onChange={(target) => {
          const fallback = target ? asFallback(target) : undefined;
          if (fallback) {
            set({ fallback });
          }
        }}
      />
      {suggestion &&
      options.fallback.type === 'flex' &&
      (preview?.unmatchedCount ?? 0) > 0 ? (
        <Alert severity="info">
          <Trans>
            Suggested for listings not in your library:{' '}
            <strong>{suggestion}</strong>. Pick it above to fill those slots
            instead of flex.
          </Trans>
        </Alert>
      ) : null}

      {loading ? <LinearProgress /> : null}
      {error ? <Alert severity="error">{error}</Alert> : null}

      {preview ? (
        <>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            <Chip label={t`${preview.titles.length} titles`} />
            <Chip label={t`${preview.slots.length} weekly slots`} />
            <Chip
              color={preview.unmatchedCount > 0 ? 'warning' : 'success'}
              label={t`${preview.unmatchedCount} listings not in library`}
            />
            {preview.window ? (
              <Chip
                variant="outlined"
                label={t`Listings ${dayjs(preview.window.start).format('ddd MMM D')} – ${dayjs(preview.window.end).format('ddd MMM D')}`}
              />
            ) : null}
          </Stack>
          {preview.filledDays.length > 0 ? (
            <Alert severity="info">
              <Trans>
                The guide has no listings for{' '}
                {preview.filledDays.map((d) => weekdays[d]).join(', ')}. Those
                days copy the nearest similar day.
              </Trans>
            </Alert>
          ) : null}

          <TitlesTable
            titles={preview.titles}
            options={options}
            onOptionsChange={onOptionsChange}
            choices={choices}
            disabled={disabled}
          />

          <Accordion disableGutters>
            <AccordionSummary expandIcon={<ExpandMore />}>
              <Typography>
                <Trans>Weekly slots</Trans>
              </Typography>
            </AccordionSummary>
            <AccordionDetails>
              <SlotsTable slots={preview.slots} />
            </AccordionDetails>
          </Accordion>
        </>
      ) : null}
    </Stack>
  );
}
