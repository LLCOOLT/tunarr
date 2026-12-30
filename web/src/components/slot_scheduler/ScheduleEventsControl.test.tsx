import { renderWithProviders, screen, within } from '@/test/utils';
import { LocalizationProvider } from '@mui/x-date-pickers';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import type { ScheduleEvent } from '@tunarr/types/api';
import { describe, expect, test, vi } from 'vitest';
import type { ProgramOption } from '../../helpers/slotSchedulerUtil.ts';
import { newScheduleEvent } from '../../model/SeasonalEventModels.ts';
import { ScheduleEventsControl } from './ScheduleEventsControl.tsx';
import { SlotProgrammingOptionsContext } from './SlotProgrammingOptionsContext.ts';

const OneHourMs = 60 * 60 * 1000;

const movieNight: ScheduleEvent = {
  id: '6c6a0b4e-2f7e-4c1b-9d55-6c1f0b7f3a10',
  name: 'Saturday Movie Night',
  enabled: true,
  kind: 'block',
  source: {
    type: 'smart-collection',
    smartCollectionId: '0b1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
  },
  order: 'shuffle',
  recurrence: {
    type: 'weekly',
    daysOfWeek: [6],
    startTimeOfDayMs: 20 * OneHourMs,
    durationMs: 3 * OneHourMs,
  },
  alignment: 'on_time',
  guideCategory: true,
};

const options: ProgramOption[] = [
  {
    type: 'smart-collection',
    collectionId: '0b1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
    description: 'Movies',
    value: '',
  },
];

function renderControl(
  props: Partial<React.ComponentProps<typeof ScheduleEventsControl>>,
) {
  const onChange = vi.fn();
  const result = renderWithProviders(
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <SlotProgrammingOptionsContext.Provider value={options}>
        <ScheduleEventsControl
          value={[]}
          onChange={onChange}
          seasonal={undefined}
          rebuildEachCycle
          {...props}
        />
      </SlotProgrammingOptionsContext.Provider>
    </LocalizationProvider>,
  );
  return { ...result, onChange };
}

describe('ScheduleEventsControl', () => {
  test('is disabled until Rebuild each cycle is on', () => {
    renderControl({ rebuildEachCycle: false });

    expect(screen.getByRole('button', { name: 'Add event' })).toBeDisabled();
    expect(
      screen.getByText('Turn on Rebuild each cycle to use events.'),
    ).toBeInTheDocument();
  });

  test('lists events with their kind and recurrence', () => {
    renderControl({ value: [movieNight] });

    expect(screen.getByText('Saturday Movie Night')).toBeInTheDocument();
    expect(
      screen.getByText('Block · Every Sat at 8:00 PM, 3 h'),
    ).toBeInTheDocument();
  });

  test('deletes and disables events', async () => {
    const { user, onChange } = renderControl({ value: [movieNight] });

    await user.click(
      screen.getByRole('checkbox', { name: 'Saturday Movie Night' }),
    );
    expect(onChange).toHaveBeenLastCalledWith([
      { ...movieNight, enabled: false },
    ]);

    await user.click(
      screen.getByRole('button', { name: 'Delete Saturday Movie Night' }),
    );
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  test('adds a new-episode night', async () => {
    const { user, onChange } = renderControl({});

    await user.click(screen.getByRole('button', { name: 'Add event' }));
    const dialog = screen.getByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    // A marathon needs a name and a show first.
    expect(save).toBeDisabled();

    await user.type(within(dialog).getByLabelText('Name'), 'New Tonight');
    await user.click(within(dialog).getByRole('combobox', { name: 'Kind' }));
    await user.click(screen.getByRole('option', { name: 'New episode night' }));
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'Only episodes not yet watched in Plex',
      }),
    );
    await user.click(save);

    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({
        name: 'New Tonight',
        kind: 'new_episodes',
        lookbackDays: 7,
        unwatchedOnly: true,
        alignment: 'on_time',
        recurrence: expect.objectContaining({ type: 'weekly' }),
      }),
    ]);
  });

  test('edits an event in place', async () => {
    const { user, onChange } = renderControl({ value: [movieNight] });

    await user.click(
      screen.getByRole('button', { name: 'Edit Saturday Movie Night' }),
    );
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: 'Start' }));
    await user.click(
      screen.getByRole('option', {
        name: 'After the current program finishes',
      }),
    );
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(onChange).toHaveBeenCalledWith([
      { ...movieNight, alignment: 'finish_current' },
    ]);
  });
});

describe('newScheduleEvent', () => {
  test('keeps the shared fields when the kind changes', () => {
    const changed = newScheduleEvent('holiday', movieNight);

    expect(changed).toEqual({
      id: movieNight.id,
      name: movieNight.name,
      enabled: true,
      recurrence: movieNight.recurrence,
      alignment: 'on_time',
      guideCategory: true,
      kind: 'holiday',
      holidayId: 'christmas',
    });
  });
});
