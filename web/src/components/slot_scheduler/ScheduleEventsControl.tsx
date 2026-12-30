import { Trans, useLingui } from '@lingui/react/macro';
import { Delete, Edit } from '@mui/icons-material';
import {
  Autocomplete,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormGroup,
  FormHelperText,
  IconButton,
  InputLabel,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { DateTimePicker, TimePicker } from '@mui/x-date-pickers';
import { useQuery } from '@tanstack/react-query';
import type { ProgramOrFolder, Show } from '@tunarr/types';
import {
  ScheduleEventSchema,
  type EventAlignment,
  type EventBlockSource,
  type EventRecurrence,
  type ScheduleEvent,
  type ScheduleEventKind,
  type SeasonalProgramming,
} from '@tunarr/types/api';
import { createTypeSearchField } from '@tunarr/shared/util';
import dayjs from 'dayjs';
import { useMemo, useState } from 'react';
import { getApiProgramGroupingsByIdOptions } from '../../generated/@tanstack/react-query.gen.ts';
import type {
  CustomShowProgramOption,
  SmartCollectionOption,
} from '../../helpers/slotSchedulerUtil.ts';
import { useSlotProgramOptionsContext } from '../../hooks/programming_controls/useSlotProgramOptions.ts';
import {
  newScheduleEvent,
  scheduleHolidays,
} from '../../model/SeasonalEventModels.ts';
import { ProgramSearchAutocomplete } from '../ProgramSearchAutocomplete.tsx';
import { Segmented } from '../ui/Segmented.tsx';

const OneMinuteMs = 60 * 1000;

const isShow = (item: ProgramOrFolder): item is Show => item.type === 'show';

function useWeekdayNames() {
  return useMemo(
    () => [0, 1, 2, 3, 4, 5, 6].map((day) => dayjs().day(day).format('ddd')),
    [],
  );
}

function useKindName() {
  const { t } = useLingui();
  return (kind: ScheduleEventKind) => {
    switch (kind) {
      case 'marathon':
        return t`Marathon`;
      case 'block':
        return t`Block`;
      case 'new_episodes':
        return t`New episode night`;
      case 'holiday':
        return t`Holiday marathon`;
    }
  };
}

/** "Sat 8:00 PM, 3 h" or "Dec 24, 6:00 PM to Dec 25, 2:00 AM". */
function useDescribeRecurrence() {
  const { t } = useLingui();
  const weekdays = useWeekdayNames();
  return (recurrence: EventRecurrence) => {
    switch (recurrence.type) {
      case 'once': {
        const start = dayjs(recurrence.startMs).format('MMM D, LT');
        const end = dayjs(recurrence.endMs).format('MMM D, LT');
        return t`${start} to ${end}`;
      }
      case 'weekly': {
        const days = [...recurrence.daysOfWeek]
          .sort((a, b) => a - b)
          .map((day) => weekdays[day])
          .join(', ');
        const time = dayjs()
          .startOf('day')
          .add(recurrence.startTimeOfDayMs)
          .format('LT');
        const minutes = Math.round(recurrence.durationMs / OneMinuteMs);
        const length =
          minutes % 60 === 0 ? t`${minutes / 60} h` : t`${minutes} min`;
        return t`Every ${days} at ${time}, ${length}`;
      }
    }
  };
}

function RecurrenceFields({
  value,
  onChange,
}: {
  value: EventRecurrence;
  onChange: (value: EventRecurrence) => void;
}) {
  const { t } = useLingui();
  const weekdays = useWeekdayNames();

  return (
    <Stack gap={2}>
      <Segmented<EventRecurrence['type']>
        aria-label={t`Repeats`}
        options={[
          { value: 'weekly', label: t`Weekly` },
          { value: 'once', label: t`Once` },
        ]}
        value={value.type}
        onChange={(type) => {
          if (type === 'once' && value.type !== 'once') {
            const start = dayjs()
              .add(1, 'day')
              .startOf('day')
              .add(value.startTimeOfDayMs);
            onChange({
              type: 'once',
              startMs: +start,
              endMs: +start + value.durationMs,
            });
          } else if (type === 'weekly' && value.type !== 'weekly') {
            const start = dayjs(value.startMs);
            onChange({
              type: 'weekly',
              daysOfWeek: [start.day()],
              startTimeOfDayMs: start.diff(start.startOf('day')),
              durationMs: Math.max(OneMinuteMs, value.endMs - value.startMs),
            });
          }
        }}
      />
      {value.type === 'weekly' ? (
        <>
          <FormGroup row aria-label={t`Days`}>
            {weekdays.map((name, day) => (
              <FormControlLabel
                key={day}
                label={name}
                control={
                  <Checkbox
                    checked={value.daysOfWeek.includes(day)}
                    onChange={(_, checked) =>
                      onChange({
                        ...value,
                        daysOfWeek: checked
                          ? [...value.daysOfWeek, day].sort((a, b) => a - b)
                          : value.daysOfWeek.filter((d) => d !== day),
                      })
                    }
                  />
                }
              />
            ))}
          </FormGroup>
          <Stack direction="row" gap={2}>
            <TimePicker
              reduceAnimations
              label={t`Starts at`}
              value={dayjs().startOf('day').add(value.startTimeOfDayMs)}
              onChange={(time) => {
                if (!time || !time.isValid()) {
                  return;
                }
                onChange({
                  ...value,
                  startTimeOfDayMs: time.diff(time.startOf('day')),
                });
              }}
            />
            <TextField
              type="number"
              label={t`Length (minutes)`}
              value={Math.round(value.durationMs / OneMinuteMs)}
              slotProps={{ htmlInput: { min: 1, step: 15 } }}
              onChange={(e) => {
                const minutes = Number.parseInt(e.target.value, 10);
                if (Number.isFinite(minutes) && minutes > 0) {
                  onChange({ ...value, durationMs: minutes * OneMinuteMs });
                }
              }}
            />
          </Stack>
        </>
      ) : (
        <Stack direction="row" gap={2}>
          <DateTimePicker
            label={t`Starts`}
            value={dayjs(value.startMs)}
            onChange={(time) => {
              if (time && time.isValid()) {
                onChange({ ...value, startMs: +time });
              }
            }}
          />
          <DateTimePicker
            label={t`Ends`}
            value={dayjs(value.endMs)}
            onChange={(time) => {
              if (time && time.isValid()) {
                onChange({ ...value, endMs: +time });
              }
            }}
          />
        </Stack>
      )}
    </Stack>
  );
}

function ShowPicker({
  showId,
  onChange,
}: {
  showId: string;
  onChange: (show: Show) => void;
}) {
  const { t } = useLingui();
  const [searchQuery, setSearchQuery] = useState('');
  const [picked, setPicked] = useState<Show | undefined>();
  const savedShowQuery = useQuery({
    ...getApiProgramGroupingsByIdOptions({ path: { id: showId } }),
    enabled: showId.length > 0 && picked?.uuid !== showId,
  });
  const saved =
    savedShowQuery.data?.type === 'show' ? savedShowQuery.data : undefined;
  const search = useMemo(
    () => ({
      query: searchQuery,
      filter: createTypeSearchField('show'),
      restrictSearchTo: ['title'],
    }),
    [searchQuery],
  );

  return (
    <ProgramSearchAutocomplete
      value={picked ?? saved ?? null}
      searchQuery={search}
      enabled={searchQuery.length >= 1}
      includeItem={isShow}
      onChange={(show) => {
        setPicked(show);
        onChange(show);
      }}
      onQueryChange={setSearchQuery}
      label={t`Show`}
    />
  );
}

function BlockSourceFields({
  value,
  onChange,
}: {
  value: EventBlockSource;
  onChange: (value: EventBlockSource) => void;
}) {
  const { t } = useLingui();
  const programOptions = useSlotProgramOptionsContext();
  const smartCollections = programOptions.filter(
    (opt): opt is SmartCollectionOption => opt.type === 'smart-collection',
  );
  const customShows = programOptions.filter(
    (opt): opt is CustomShowProgramOption => opt.type === 'custom-show',
  );

  return (
    <Stack gap={2}>
      <FormControl>
        <InputLabel id="event-block-source">
          <Trans>Content</Trans>
        </InputLabel>
        <Select
          labelId="event-block-source"
          label={t`Content`}
          value={value.type}
          onChange={(e) => {
            switch (e.target.value) {
              case 'show':
                onChange({ type: 'show', showId: '' });
                return;
              case 'smart-collection':
                onChange({ type: 'smart-collection', smartCollectionId: '' });
                return;
              case 'custom-show':
                onChange({ type: 'custom-show', customShowId: '' });
                return;
            }
          }}
        >
          <MenuItem value="smart-collection">
            <Trans>Smart collection</Trans>
          </MenuItem>
          <MenuItem value="custom-show">
            <Trans>Playlist</Trans>
          </MenuItem>
          <MenuItem value="show">
            <Trans>Show</Trans>
          </MenuItem>
        </Select>
      </FormControl>
      {value.type === 'show' && (
        <ShowPicker
          showId={value.showId}
          onChange={(show) => onChange({ type: 'show', showId: show.uuid })}
        />
      )}
      {value.type === 'smart-collection' && (
        <Autocomplete<SmartCollectionOption>
          options={smartCollections}
          value={
            smartCollections.find(
              (opt) => opt.collectionId === value.smartCollectionId,
            ) ?? null
          }
          getOptionLabel={(opt) => opt.description}
          isOptionEqualToValue={(opt, v) => opt.collectionId === v.collectionId}
          onChange={(_, opt) =>
            opt
              ? onChange({
                  type: 'smart-collection',
                  smartCollectionId: opt.collectionId,
                })
              : void 0
          }
          renderInput={(params) => (
            <TextField {...params} label={t`Smart Collection`} />
          )}
        />
      )}
      {value.type === 'custom-show' && (
        <Autocomplete<CustomShowProgramOption>
          options={customShows}
          value={
            customShows.find(
              (opt) => opt.customShowId === value.customShowId,
            ) ?? null
          }
          getOptionLabel={(opt) => opt.description}
          isOptionEqualToValue={(opt, v) => opt.customShowId === v.customShowId}
          onChange={(_, opt) =>
            opt
              ? onChange({
                  type: 'custom-show',
                  customShowId: opt.customShowId,
                })
              : void 0
          }
          renderInput={(params) => (
            <TextField {...params} label={t`Playlist`} />
          )}
        />
      )}
    </Stack>
  );
}

function KindFields({
  value,
  onChange,
  seasonal,
}: {
  value: ScheduleEvent;
  onChange: (value: ScheduleEvent) => void;
  seasonal: SeasonalProgramming | undefined;
}) {
  const { t } = useLingui();
  switch (value.kind) {
    case 'marathon':
      return (
        <>
          <ShowPicker
            showId={value.showId}
            onChange={(show) => onChange({ ...value, showId: show.uuid })}
          />
          <TextField
            type="number"
            label={t`Season`}
            value={value.seasonNumber ?? ''}
            helperText={t`Leave empty to run every season, in episode order.`}
            slotProps={{ htmlInput: { min: 0, step: 1 } }}
            onChange={(e) => {
              const season = Number.parseInt(e.target.value, 10);
              const { seasonNumber: _, ...rest } = value;
              onChange(
                Number.isFinite(season) && season >= 0
                  ? { ...rest, seasonNumber: season }
                  : rest,
              );
            }}
          />
        </>
      );
    case 'block':
      return (
        <>
          <BlockSourceFields
            value={value.source}
            onChange={(source) => onChange({ ...value, source })}
          />
          <FormControl>
            <InputLabel id="event-block-order">
              <Trans>Order</Trans>
            </InputLabel>
            <Select
              labelId="event-block-order"
              label={t`Order`}
              value={value.order}
              onChange={(e) =>
                onChange({
                  ...value,
                  order: e.target.value === 'ordered' ? 'ordered' : 'shuffle',
                })
              }
            >
              <MenuItem value="shuffle">
                <Trans>Shuffle</Trans>
              </MenuItem>
              <MenuItem value="ordered">
                <Trans>In order</Trans>
              </MenuItem>
            </Select>
          </FormControl>
        </>
      );
    case 'new_episodes':
      return (
        <>
          <Typography variant="body2" color="text.secondary">
            <Trans>
              Airs the newest episodes added to the shows this schedule plays,
              shows with the newest episodes first. When there are none, or they
              run out, the regular schedule plays.
            </Trans>
          </Typography>
          <TextField
            type="number"
            label={t`Added within the last (days)`}
            value={value.lookbackDays}
            slotProps={{ htmlInput: { min: 1, step: 1 } }}
            onChange={(e) => {
              const days = Number.parseInt(e.target.value, 10);
              if (Number.isFinite(days) && days > 0) {
                onChange({ ...value, lookbackDays: days });
              }
            }}
          />
          <FormControlLabel
            control={
              <Checkbox
                checked={value.unwatchedOnly}
                onChange={(_, checked) =>
                  onChange({ ...value, unwatchedOnly: checked })
                }
              />
            }
            label={<Trans>Only episodes not yet watched in Plex</Trans>}
          />
        </>
      );
    case 'holiday': {
      const holidays = scheduleHolidays(seasonal);
      return (
        <FormControl>
          <InputLabel id="event-holiday">
            <Trans>Holiday</Trans>
          </InputLabel>
          <Select
            labelId="event-holiday"
            label={t`Holiday`}
            value={value.holidayId}
            onChange={(e) => onChange({ ...value, holidayId: e.target.value })}
          >
            {holidays.map((holiday) => (
              <MenuItem key={holiday.id} value={holiday.id}>
                {holiday.name}
              </MenuItem>
            ))}
          </Select>
          <FormHelperText>
            <Trans>
              Only airs on days of the holiday, with this schedule's programs
              about it.
            </Trans>
          </FormHelperText>
        </FormControl>
      );
    }
  }
}

function EventDialog({
  event,
  seasonal,
  onClose,
  onSave,
}: {
  event: ScheduleEvent;
  seasonal: SeasonalProgramming | undefined;
  onClose: () => void;
  onSave: (event: ScheduleEvent) => void;
}) {
  const { t } = useLingui();
  const kindName = useKindName();
  const [value, setValue] = useState(event);
  const parsed = ScheduleEventSchema.safeParse(value);
  const recurrenceValid =
    value.recurrence.type === 'weekly' ||
    value.recurrence.endMs > value.recurrence.startMs;

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        <Trans>Event</Trans>
      </DialogTitle>
      <DialogContent>
        <Stack gap={2} sx={{ pt: 1 }}>
          <TextField
            label={t`Name`}
            value={value.name}
            helperText={t`Shown in the guide, e.g. "Saturday Movie Night".`}
            onChange={(e) => setValue({ ...value, name: e.target.value })}
          />
          <FormControl>
            <InputLabel id="event-kind">
              <Trans>Kind</Trans>
            </InputLabel>
            <Select
              labelId="event-kind"
              label={t`Kind`}
              value={value.kind}
              onChange={(e) => {
                switch (e.target.value) {
                  case 'marathon':
                  case 'block':
                  case 'new_episodes':
                  case 'holiday':
                    if (e.target.value !== value.kind) {
                      setValue(newScheduleEvent(e.target.value, value));
                    }
                    return;
                }
              }}
            >
              {(['marathon', 'block', 'new_episodes', 'holiday'] as const).map(
                (kind) => (
                  <MenuItem key={kind} value={kind}>
                    {kindName(kind)}
                  </MenuItem>
                ),
              )}
            </Select>
          </FormControl>
          <KindFields value={value} onChange={setValue} seasonal={seasonal} />
          <Typography variant="subtitle2">
            <Trans>When</Trans>
          </Typography>
          <RecurrenceFields
            value={value.recurrence}
            onChange={(recurrence) => setValue({ ...value, recurrence })}
          />
          <FormControl>
            <InputLabel id="event-alignment">
              <Trans>Start</Trans>
            </InputLabel>
            <Select
              labelId="event-alignment"
              label={t`Start`}
              value={value.alignment}
              onChange={(e) => {
                const alignment: EventAlignment =
                  e.target.value === 'finish_current'
                    ? 'finish_current'
                    : 'on_time';
                setValue({ ...value, alignment });
              }}
            >
              <MenuItem value="on_time">
                <Trans>On time</Trans>
              </MenuItem>
              <MenuItem value="finish_current">
                <Trans>After the current program finishes</Trans>
              </MenuItem>
            </Select>
            <FormHelperText>
              {value.alignment === 'on_time' ? (
                <Trans>
                  The schedule before the event only plays programs that end in
                  time and fills the gap. The event only plays programs that end
                  by its end.
                </Trans>
              ) : (
                <Trans>
                  A program airing when the event starts plays to its end, and
                  the event's last program may run past its end.
                </Trans>
              )}
            </FormHelperText>
          </FormControl>
          <FormControlLabel
            control={
              <Checkbox
                checked={value.guideCategory}
                onChange={(_, checked) =>
                  setValue({ ...value, guideCategory: checked })
                }
              />
            }
            label={<Trans>Show the event's name as a guide category</Trans>}
          />
          {!recurrenceValid && (
            <FormHelperText error>
              <Trans>The event must end after it starts.</Trans>
            </FormHelperText>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="contained"
          disabled={!parsed.success || !recurrenceValid}
          onClick={() => {
            if (parsed.success) {
              onSave(parsed.data);
            }
          }}
        >
          <Trans>Save</Trans>
        </Button>
      </DialogActions>
    </Dialog>
  );
}

type Props = {
  value: ScheduleEvent[] | undefined;
  onChange: (value: ScheduleEvent[]) => void;
  // The schedule's holidays, for holiday marathons.
  seasonal: SeasonalProgramming | undefined;
  // Events are placed in later cycles, so they need Rebuild each cycle.
  rebuildEachCycle: boolean;
};

/**
 * The events of a slot schedule: marathons, blocks, new-episode nights and
 * holiday marathons (plans/seasonal-programming-and-events.md).
 */
export function ScheduleEventsControl({
  value,
  onChange,
  seasonal,
  rebuildEachCycle,
}: Props) {
  const { t } = useLingui();
  const events = value ?? [];
  const [editing, setEditing] = useState<ScheduleEvent | undefined>();
  const kindName = useKindName();
  const describeRecurrence = useDescribeRecurrence();

  const save = (event: ScheduleEvent) => {
    onChange(
      events.some((e) => e.id === event.id)
        ? events.map((e) => (e.id === event.id ? event : e))
        : [...events, event],
    );
    setEditing(undefined);
  };

  return (
    <FormGroup>
      <Typography>
        <Trans>Events</Trans>
      </Typography>
      <FormHelperText>
        {rebuildEachCycle ? (
          <Trans>
            Events take over the schedule for a while: a marathon of one show, a
            weekly block such as a movie night, a night of new episodes, or a
            holiday marathon. The regular schedule plays around them, and shows
            they interrupt continue where they left off. The guide marks their
            airings.
          </Trans>
        ) : (
          <Trans>Turn on Rebuild each cycle to use events.</Trans>
        )}
      </FormHelperText>
      {events.length > 0 && (
        <List dense disablePadding sx={{ maxWidth: 640 }}>
          {events.map((event) => (
            <ListItem
              key={event.id}
              disableGutters
              secondaryAction={
                <>
                  <IconButton
                    aria-label={t`Edit ${event.name}`}
                    disabled={!rebuildEachCycle}
                    onClick={() => setEditing(event)}
                  >
                    <Edit />
                  </IconButton>
                  <IconButton
                    aria-label={t`Delete ${event.name}`}
                    onClick={() =>
                      onChange(events.filter((e) => e.id !== event.id))
                    }
                  >
                    <Delete />
                  </IconButton>
                </>
              }
            >
              <Switch
                checked={event.enabled}
                disabled={!rebuildEachCycle}
                slotProps={{ input: { 'aria-label': event.name } }}
                onChange={(_, checked) =>
                  onChange(
                    events.map((e) =>
                      e.id === event.id ? { ...e, enabled: checked } : e,
                    ),
                  )
                }
              />
              <ListItemText
                primary={event.name}
                secondary={`${kindName(event.kind)} · ${describeRecurrence(event.recurrence)}`}
              />
            </ListItem>
          ))}
        </List>
      )}
      <div>
        <Button
          variant="outlined"
          sx={{ mt: 1 }}
          disabled={!rebuildEachCycle}
          onClick={() => setEditing(newScheduleEvent('marathon'))}
        >
          <Trans>Add event</Trans>
        </Button>
      </div>
      {editing && (
        <EventDialog
          event={editing}
          seasonal={seasonal}
          onClose={() => setEditing(undefined)}
          onSave={save}
        />
      )}
    </FormGroup>
  );
}
