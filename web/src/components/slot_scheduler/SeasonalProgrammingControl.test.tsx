import { renderWithProviders, screen } from '@/test/utils';
import { describe, expect, test, vi } from 'vitest';
import {
  defaultSeasonalProgramming,
  scheduleHolidays,
} from '../../model/SeasonalEventModels.ts';
import { SeasonalProgrammingControl } from './SeasonalProgrammingControl.tsx';

describe('SeasonalProgrammingControl', () => {
  test('is disabled until Rebuild each cycle is on', () => {
    renderWithProviders(
      <SeasonalProgrammingControl
        value={undefined}
        onChange={vi.fn()}
        rebuildEachCycle={false}
      />,
    );

    expect(
      screen.getByRole('checkbox', { name: 'Seasonal programming' }),
    ).toBeDisabled();
    expect(
      screen.getByText(
        'Turn on Rebuild each cycle to use seasonal programming.',
      ),
    ).toBeInTheDocument();
  });

  test('turning it on keeps the defaults', async () => {
    const onChange = vi.fn();
    const { user } = renderWithProviders(
      <SeasonalProgrammingControl
        value={undefined}
        onChange={onChange}
        rebuildEachCycle
      />,
    );

    await user.click(
      screen.getByRole('checkbox', { name: 'Seasonal programming' }),
    );

    expect(onChange).toHaveBeenCalledWith({
      ...defaultSeasonalProgramming,
      enabled: true,
    });
  });

  test('lists the built-in holidays and turns one off', async () => {
    const onChange = vi.fn();
    const { user } = renderWithProviders(
      <SeasonalProgrammingControl
        value={{ ...defaultSeasonalProgramming, enabled: true }}
        onChange={onChange}
        rebuildEachCycle
      />,
    );

    expect(screen.getByText('Dec 1 to Dec 26')).toBeInTheDocument();
    expect(
      screen.getByText('The week of the 4th Thursday of November'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Halloween' }));

    expect(onChange).toHaveBeenCalledWith({
      ...defaultSeasonalProgramming,
      enabled: true,
      holidays: [{ id: 'halloween', enabled: false }],
    });
  });

  test('adds a custom holiday with its keywords', async () => {
    const onChange = vi.fn();
    const { user } = renderWithProviders(
      <SeasonalProgrammingControl
        value={{ ...defaultSeasonalProgramming, enabled: true }}
        onChange={onChange}
        rebuildEachCycle
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Add holiday' }));
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText('Name'), 'Star Wars Day');
    await user.type(screen.getByLabelText('Keywords'), 'star wars, jedi');
    await user.click(save);

    const saved = onChange.mock.lastCall?.[0];
    expect(saved?.holidays).toEqual([
      expect.objectContaining({
        name: 'Star Wars Day',
        enabled: true,
        keywords: ['star wars', 'jedi'],
        window: { start: { month: 1, day: 1 }, end: { month: 1, day: 1 } },
      }),
    ]);
  });
});

describe('scheduleHolidays', () => {
  test('applies overrides and appends custom holidays', () => {
    const holidays = scheduleHolidays({
      ...defaultSeasonalProgramming,
      holidays: [
        { id: 'christmas', name: 'Xmas', enabled: true },
        { id: 'easter', enabled: false },
        {
          id: 'custom-1',
          name: 'Pi Day',
          enabled: true,
          window: { start: { month: 3, day: 14 }, end: { month: 3, day: 14 } },
          keywords: ['pi'],
        },
      ],
    });

    expect(holidays.find((h) => h.id === 'christmas')?.name).toBe('Xmas');
    expect(holidays.find((h) => h.id === 'easter')?.enabled).toBe(false);
    expect(holidays.at(-1)).toEqual({
      id: 'custom-1',
      name: 'Pi Day',
      enabled: true,
    });
  });
});
