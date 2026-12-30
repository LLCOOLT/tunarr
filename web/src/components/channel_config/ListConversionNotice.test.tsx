import { getApiChannelsByIdScheduleQueryKey } from '@/generated/@tanstack/react-query.gen.ts';
import type * as Gen from '@/generated/@tanstack/react-query.gen.ts';
import useStore from '@/store/index.ts';
import {
  renderWithProviders,
  screen,
  seededQueryClient,
  waitFor,
} from '@/test/utils';
import { describe, expect, test, vi } from 'vitest';
import { ListConversionNotice } from './ListConversionNotice.tsx';

const mocks = vi.hoisted(() => ({ restore: vi.fn() }));

vi.mock('@/generated/@tanstack/react-query.gen.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Gen>()),
  restoreChannelListLineupMutation: () => ({
    mutationFn: (vars: unknown) => Promise.resolve(mocks.restore(vars)),
  }),
  // The restore reloads the restored list into the channel editor.
  getApiChannelsByIdProgrammingOptions: (opts: { path: { id: string } }) => ({
    queryKey: ['restored-programming', opts.path.id],
    queryFn: () =>
      Promise.resolve({
        id: opts.path.id,
        totalPrograms: 0,
        programs: {},
        lineup: [],
        startTimeOffsets: [],
      }),
  }),
}));

const channelId = '6f1c2a5e-0000-4000-8000-000000000001';

function renderNotice(schedule: unknown) {
  return renderWithProviders(<ListConversionNotice channelId={channelId} />, {
    queryClient: seededQueryClient([
      [
        getApiChannelsByIdScheduleQueryKey({ path: { id: channelId } }),
        schedule,
      ],
    ]),
  });
}

describe('ListConversionNotice', () => {
  test('stays hidden on a channel Tunarr did not convert', () => {
    renderNotice({ rebuildEachCycle: true });
    expect(
      screen.queryByRole('button', {
        name: 'Restore the original program list',
      }),
    ).not.toBeInTheDocument();
  });

  test('restores the original list after confirming', async () => {
    const { user } = renderNotice({
      rebuildEachCycle: true,
      listConversion: { convertedAt: Date.UTC(2026, 11, 1, 12) },
    });

    expect(screen.getByText(/TV-style schedule on/)).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Restore the original program list' }),
    );
    expect(mocks.restore).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Restore' }));

    await waitFor(() =>
      expect(mocks.restore).toHaveBeenCalledWith(
        expect.objectContaining({ path: { id: channelId } }),
      ),
    );
    await waitFor(() =>
      expect(useStore.getState().channelEditor.programsLoaded).toBe(true),
    );
    expect(useStore.getState().channelEditor.schedule).toBeUndefined();
  });
});
