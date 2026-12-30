import { Trans, useLingui } from '@lingui/react/macro';
import { Delete, Edit } from '@mui/icons-material';
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormGroup,
  FormHelperText,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Slider,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import {
  BuiltinHolidays,
  isBuiltinHolidayId,
  type BuiltinHoliday,
  type HolidayWindow,
  type MonthDay,
  type SeasonalHoliday,
  type SeasonalProgramming,
} from '@tunarr/types/api';
import { useState } from 'react';
import { v4 } from 'uuid';
import {
  defaultSeasonalProgramming,
  formatMonthDay,
} from '../../model/SeasonalEventModels.ts';

const defaultWindow: HolidayWindow = {
  start: { month: 1, day: 1 },
  end: { month: 1, day: 1 },
};

type HolidayDraft = {
  id: string;
  builtin?: BuiltinHoliday;
  name: string;
  useDefaultDates: boolean;
  window: HolidayWindow;
  keywords: string;
};

function draftFor(
  holiday: SeasonalHoliday | undefined,
  builtin: BuiltinHoliday | undefined,
): HolidayDraft {
  return {
    id: holiday?.id ?? builtin?.id ?? v4(),
    builtin,
    name: holiday?.name ?? builtin?.name ?? '',
    useDefaultDates: !!builtin && !holiday?.window,
    window:
      holiday?.window ??
      (builtin?.rule.type === 'fixed' ? builtin.rule.window : defaultWindow),
    keywords: (holiday?.keywords ?? []).join(', '),
  };
}

function MonthDayFields({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: MonthDay;
  onChange: (value: MonthDay) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const parse = (raw: string, max: number) => {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 1 && parsed <= max
      ? parsed
      : undefined;
  };
  return (
    <Stack direction="row" gap={1} alignItems="center">
      <Typography sx={{ minWidth: 48 }}>{label}</Typography>
      <TextField
        type="number"
        label={t`Month`}
        value={value.month}
        disabled={disabled}
        slotProps={{ htmlInput: { min: 1, max: 12 } }}
        onChange={(e) => {
          const month = parse(e.target.value, 12);
          if (month) {
            onChange({ ...value, month });
          }
        }}
      />
      <TextField
        type="number"
        label={t`Day`}
        value={value.day}
        disabled={disabled}
        slotProps={{ htmlInput: { min: 1, max: 31 } }}
        onChange={(e) => {
          const day = parse(e.target.value, 31);
          if (day) {
            onChange({ ...value, day });
          }
        }}
      />
    </Stack>
  );
}

function HolidayDialog({
  draft,
  onClose,
  onSave,
}: {
  draft: HolidayDraft;
  onClose: () => void;
  onSave: (holiday: SeasonalHoliday) => void;
}) {
  const { t } = useLingui();
  const [value, setValue] = useState(draft);
  const keywords = value.keywords
    .split(',')
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword.length > 0);
  const valid =
    value.name.trim().length > 0 && (!!value.builtin || keywords.length > 0);

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        {value.builtin ? (
          <Trans>Edit {value.builtin.name}</Trans>
        ) : (
          <Trans>Custom holiday</Trans>
        )}
      </DialogTitle>
      <DialogContent>
        <Stack gap={2} sx={{ pt: 1 }}>
          <TextField
            label={t`Name`}
            value={value.name}
            onChange={(e) => setValue({ ...value, name: e.target.value })}
          />
          {value.builtin && (
            <FormControlLabel
              control={
                <Checkbox
                  checked={value.useDefaultDates}
                  onChange={(_, checked) =>
                    setValue({ ...value, useDefaultDates: checked })
                  }
                />
              }
              label={<Trans>Use the default dates</Trans>}
            />
          )}
          <MonthDayFields
            label={t`From`}
            value={value.window.start}
            disabled={value.useDefaultDates}
            onChange={(start) =>
              setValue({ ...value, window: { ...value.window, start } })
            }
          />
          <MonthDayFields
            label={t`To`}
            value={value.window.end}
            disabled={value.useDefaultDates}
            onChange={(end) =>
              setValue({ ...value, window: { ...value.window, end } })
            }
          />
          <TextField
            label={value.builtin ? t`Extra keywords` : t`Keywords`}
            value={value.keywords}
            helperText={t`Comma-separated words or phrases matched as whole words in titles, summaries, labels, collections and genres.`}
            onChange={(e) => setValue({ ...value, keywords: e.target.value })}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="contained"
          disabled={!valid}
          onClick={() =>
            onSave({
              id: value.id,
              name: value.name.trim(),
              enabled: true,
              ...(value.useDefaultDates ? {} : { window: value.window }),
              ...(keywords.length > 0 ? { keywords } : {}),
            })
          }
        >
          <Trans>Save</Trans>
        </Button>
      </DialogActions>
    </Dialog>
  );
}

type Props = {
  value: SeasonalProgramming | undefined;
  onChange: (value: SeasonalProgramming) => void;
  // Seasonal programming acts on later cycles, so it needs Rebuild each cycle.
  rebuildEachCycle: boolean;
};

/**
 * The seasonal programming setting of a slot schedule
 * (plans/seasonal-programming-and-events.md).
 */
export function SeasonalProgrammingControl({
  value,
  onChange,
  rebuildEachCycle,
}: Props) {
  const { t } = useLingui();
  const config = value ?? defaultSeasonalProgramming;
  const enabled = config.enabled && rebuildEachCycle;
  const [editing, setEditing] = useState<HolidayDraft | undefined>();

  const overrideFor = (id: string) =>
    config.holidays.find((holiday) => holiday.id === id);

  const saveHoliday = (holiday: SeasonalHoliday) => {
    const existing = overrideFor(holiday.id);
    const merged = { ...holiday, enabled: existing?.enabled ?? true };
    onChange({
      ...config,
      holidays: existing
        ? config.holidays.map((h) => (h.id === holiday.id ? merged : h))
        : [...config.holidays, merged],
    });
    setEditing(undefined);
  };

  const setHolidayEnabled = (id: string, holidayEnabled: boolean) => {
    const existing = overrideFor(id);
    onChange({
      ...config,
      holidays: existing
        ? config.holidays.map((h) =>
            h.id === id ? { ...h, enabled: holidayEnabled } : h,
          )
        : [...config.holidays, { id, enabled: holidayEnabled }],
    });
  };

  const removeHoliday = (id: string) =>
    onChange({
      ...config,
      holidays: config.holidays.filter((holiday) => holiday.id !== id),
    });

  const describeDates = (
    builtin: BuiltinHoliday | undefined,
    override: SeasonalHoliday | undefined,
  ) => {
    const window =
      override?.window ??
      (builtin?.rule.type === 'fixed' ? builtin.rule.window : undefined);
    if (window) {
      const start = formatMonthDay(window.start);
      const end = formatMonthDay(window.end);
      return start === end ? start : t`${start} to ${end}`;
    }
    switch (builtin?.rule.type) {
      case 'thanksgiving_week':
        return t`The week of the 4th Thursday of November`;
      case 'easter_week':
        return t`The week before Easter Sunday`;
      case 'fixed':
      case undefined:
        return '';
    }
  };

  const customHolidays = config.holidays.filter(
    (holiday) => !isBuiltinHolidayId(holiday.id),
  );

  return (
    <FormGroup>
      <FormControlLabel
        control={
          <Switch
            checked={enabled}
            disabled={!rebuildEachCycle}
            onChange={(_, checked) => onChange({ ...config, enabled: checked })}
          />
        }
        label={<Trans>Seasonal programming</Trans>}
      />
      <FormHelperText>
        {rebuildEachCycle ? (
          <Trans>
            Around a holiday, slots air their own holiday episodes and movies
            more often, on top of their normal rotation. The rest of the year,
            holiday programs are held back, so a Christmas episode does not air
            in July. Holiday programs are found by keywords in their titles,
            summaries, labels, collections and genres.
          </Trans>
        ) : (
          <Trans>Turn on Rebuild each cycle to use seasonal programming.</Trans>
        )}
      </FormHelperText>
      {enabled && (
        <Stack gap={2} sx={{ mt: 2, maxWidth: 640 }}>
          <Stack>
            <Typography variant="body2" id="seasonal-share">
              <Trans>In-season share of airings</Trans>
            </Typography>
            <Slider
              aria-labelledby="seasonal-share"
              min={0}
              max={1}
              step={0.05}
              value={config.inSeasonShare}
              valueLabelDisplay="auto"
              valueLabelFormat={(v) => `${Math.round(v * 100)}%`}
              onChange={(_, share) => {
                if (typeof share === 'number') {
                  onChange({ ...config, inSeasonShare: share });
                }
              }}
            />
            <FormHelperText>
              <Trans>
                At 25%, every fourth airing of a slot that has holiday programs
                is one of them while the holiday is in season.
              </Trans>
            </FormHelperText>
          </Stack>
          <FormControlLabel
            control={
              <Switch
                checked={config.holdBackOutOfSeason}
                onChange={(_, checked) =>
                  onChange({ ...config, holdBackOutOfSeason: checked })
                }
              />
            }
            label={<Trans>Hold holiday programs back out of season</Trans>}
          />
          <Typography variant="subtitle2">
            <Trans>Holidays</Trans>
          </Typography>
          <List dense disablePadding>
            {BuiltinHolidays.map((builtin) => {
              const override = overrideFor(builtin.id);
              const name = override?.name ?? builtin.name;
              return (
                <ListItem
                  key={builtin.id}
                  disableGutters
                  secondaryAction={
                    <IconButton
                      aria-label={t`Edit ${name}`}
                      onClick={() => setEditing(draftFor(override, builtin))}
                    >
                      <Edit />
                    </IconButton>
                  }
                >
                  <Switch
                    checked={override?.enabled ?? true}
                    slotProps={{ input: { 'aria-label': name } }}
                    onChange={(_, checked) =>
                      setHolidayEnabled(builtin.id, checked)
                    }
                  />
                  <ListItemText
                    primary={name}
                    secondary={describeDates(builtin, override)}
                  />
                </ListItem>
              );
            })}
            {customHolidays.map((holiday) => {
              const name = holiday.name ?? holiday.id;
              return (
                <ListItem
                  key={holiday.id}
                  disableGutters
                  secondaryAction={
                    <>
                      <IconButton
                        aria-label={t`Edit ${name}`}
                        onClick={() => setEditing(draftFor(holiday, undefined))}
                      >
                        <Edit />
                      </IconButton>
                      <IconButton
                        aria-label={t`Delete ${name}`}
                        onClick={() => removeHoliday(holiday.id)}
                      >
                        <Delete />
                      </IconButton>
                    </>
                  }
                >
                  <Switch
                    checked={holiday.enabled}
                    slotProps={{ input: { 'aria-label': name } }}
                    onChange={(_, checked) =>
                      setHolidayEnabled(holiday.id, checked)
                    }
                  />
                  <ListItemText
                    primary={name}
                    secondary={describeDates(undefined, holiday)}
                  />
                </ListItem>
              );
            })}
          </List>
          <div>
            <Button
              variant="outlined"
              onClick={() => setEditing(draftFor(undefined, undefined))}
            >
              <Trans>Add holiday</Trans>
            </Button>
          </div>
        </Stack>
      )}
      {editing && (
        <HolidayDialog
          draft={editing}
          onClose={() => setEditing(undefined)}
          onSave={saveHoliday}
        />
      )}
    </FormGroup>
  );
}
