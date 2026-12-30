import { renderWithProviders, screen, waitFor } from '@/test/utils';
import type { GuideMirror } from '@tunarr/types/api';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type * as Sdk from '../../generated/sdk.gen.ts';
import { ChannelMirrorCard } from './ChannelMirrorCard.tsx';

const sdk = vi.hoisted(() => ({
  getChannelGuideMirror: vi.fn(),
  resyncGuideMirror: vi.fn(),
  updateGuideMirror: vi.fn(),
  deleteGuideMirror: vi.fn(),
}));

vi.mock('../../generated/sdk.gen.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Sdk>()),
  ...sdk,
}));

const mirror: GuideMirror = {
  id: 'mirror-1',
  channelId: 'channel-1',
  sourceId: 'source-1',
  sourceName: 'My provider',
  sourceChannelId: 'AMC.us',
  sourceChannelName: 'AMC',
  options: {
    keepInSync: true,
    timeBasis: 'absolute',
    exactEpisodes: true,
    fallback: { type: 'flex' },
    overrides: {},
  },
  lastSyncedAt: Date.now(),
  lastSyncError: 'Plex guide data (experimental) could not load 2026-12-30',
  createdAt: 0,
  updatedAt: 0,
};

beforeEach(() => {
  for (const fn of Object.values(sdk)) {
    fn.mockReset();
  }
});

describe('ChannelMirrorCard', () => {
  test('renders nothing for a channel that is not a mirror', async () => {
    sdk.getChannelGuideMirror.mockResolvedValue({ data: null });
    const { container } = renderWithProviders(
      <ChannelMirrorCard channelId="channel-1" />,
    );
    await waitFor(() => expect(sdk.getChannelGuideMirror).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  test('shows the source and last error, and resyncs on demand', async () => {
    sdk.getChannelGuideMirror.mockResolvedValue({ data: mirror });
    sdk.resyncGuideMirror.mockResolvedValue({
      data: { slotCount: 42, pinnedCount: 3, unmatchedCount: 0 },
    });
    const { user } = renderWithProviders(
      <ChannelMirrorCard channelId="channel-1" />,
    );

    expect(await screen.findByText('AMC')).toBeInTheDocument();
    expect(screen.getByText(/from My provider/)).toBeInTheDocument();
    expect(screen.getByText(/could not load 2026-12-30/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Resync now' }));
    await waitFor(() =>
      expect(sdk.resyncGuideMirror).toHaveBeenCalledWith(
        expect.objectContaining({ path: { id: 'mirror-1' } }),
      ),
    );
  });

  test('turning off keep in sync saves the option', async () => {
    sdk.getChannelGuideMirror.mockResolvedValue({ data: mirror });
    sdk.updateGuideMirror.mockResolvedValue({ data: mirror });
    const { user } = renderWithProviders(
      <ChannelMirrorCard channelId="channel-1" />,
    );
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'Rebuild when the guide source refreshes',
      }),
    );
    await waitFor(() =>
      expect(sdk.updateGuideMirror).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { id: 'mirror-1' },
          body: { options: { ...mirror.options, keepInSync: false } },
        }),
      ),
    );
  });
});
