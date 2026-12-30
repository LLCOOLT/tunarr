import { navigateMock } from '@/test/routerMock.tsx';
import { renderWithProviders, screen, waitFor, withinRow } from '@/test/utils';
import type {
  GuideSource,
  MirrorPreviewRequest,
  MirrorPreviewResponse,
} from '@tunarr/types/api';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type * as Sdk from '../../generated/sdk.gen.ts';
import { CopyCableChannelPage } from './CopyCableChannelPage.tsx';

vi.mock('@tanstack/react-router', () => import('@/test/routerMock.tsx'));

const sdk = vi.hoisted(() => ({
  getGuideSources: vi.fn(),
  getGuideSourceChannels: vi.fn(),
  previewGuideMirror: vi.fn(),
  createGuideMirror: vi.fn(),
  getApiCustomShows: vi.fn(),
  getApiSmartCollections: vi.fn(),
  getApiMediaSources: vi.fn(),
}));

vi.mock('../../generated/sdk.gen.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Sdk>()),
  ...sdk,
}));

const SourceId = '55555555-5555-4555-8555-555555555555';
const CollectionId = '33333333-3333-4333-8333-333333333333';

const source: GuideSource = {
  id: SourceId,
  name: 'My provider',
  config: { type: 'xmltv', url: 'https://example.com/guide.xml' },
  refreshHours: 24,
  lastRefreshedAt: Date.now(),
  lastRefreshError: null,
  channelCount: 2,
  experimental: false,
  createdAt: 0,
  updatedAt: 0,
};

const preview: MirrorPreviewResponse = {
  window: { start: 0, end: 7 * 24 * 3_600_000 },
  airings: [],
  titles: [
    {
      key: 'walking dead',
      title: 'The Walking Dead',
      isMovie: false,
      airingCount: 5,
      categories: ['Drama'],
      autoMatch: {
        target: { type: 'show', showId: 'twd' },
        label: 'The Walking Dead',
        confidence: 1,
        source: 'auto',
      },
      resolved: {
        target: { type: 'show', showId: 'twd' },
        label: 'The Walking Dead',
        confidence: 1,
        source: 'auto',
      },
      candidates: [
        {
          target: { type: 'show', showId: 'twd' },
          label: 'The Walking Dead',
          confidence: 1,
          source: 'auto',
        },
      ],
    },
    {
      key: 'storage wars',
      title: 'Storage Wars',
      isMovie: false,
      airingCount: 3,
      categories: ['Reality'],
      autoMatch: null,
      resolved: {
        target: { type: 'flex' },
        label: 'Flex',
        confidence: 0,
        source: 'fallback',
      },
      candidates: [],
    },
  ],
  slots: [
    {
      startTime: 20 * 3_600_000,
      durationMs: 3_600_000,
      label: 'The Walking Dead',
      type: 'show',
      pinned: false,
      filled: false,
    },
  ],
  filledDays: [6],
  unmatchedCount: 3,
  suggestedFallback: null,
};

beforeEach(() => {
  for (const fn of Object.values(sdk)) {
    fn.mockReset();
  }
  navigateMock.mockClear();
  sdk.getGuideSources.mockResolvedValue({ data: [source] });
  sdk.getGuideSourceChannels.mockResolvedValue({
    data: [
      { id: 'AMC.us', name: 'AMC', number: '47', airingCount: 300 },
      { id: 'HIST.us', name: 'History', airingCount: 280 },
    ],
  });
  sdk.previewGuideMirror.mockResolvedValue({ data: preview });
  sdk.createGuideMirror.mockResolvedValue({
    data: {
      channel: { id: 'new-channel' },
      mirror: {
        id: 'm',
        channelId: 'new-channel',
        sourceId: SourceId,
        sourceChannelId: 'AMC.us',
        sourceChannelName: 'AMC',
        options: preview,
        lastSyncedAt: null,
        lastSyncError: null,
        createdAt: 0,
        updatedAt: 0,
      },
    },
  });
  sdk.getApiCustomShows.mockResolvedValue({ data: [] });
  sdk.getApiSmartCollections.mockResolvedValue({
    data: [{ uuid: CollectionId, name: 'Reality TV', keywords: '' }],
  });
  sdk.getApiMediaSources.mockResolvedValue({ data: [] });
});

const lastPreviewRequest = (): MirrorPreviewRequest | undefined => {
  const call = sdk.previewGuideMirror.mock.lastCall as
    | [{ body: MirrorPreviewRequest }]
    | undefined;
  return call?.[0].body;
};

describe('CopyCableChannelPage', () => {
  test('picks a source and channel, remaps a title and creates the channel', async () => {
    const { user } = renderWithProviders(<CopyCableChannelPage />);

    await user.click(await screen.findByRole('combobox', { name: 'Source' }));
    await user.click(
      await screen.findByRole('option', { name: 'My provider' }),
    );

    await user.click(
      await screen.findByText('47 · AMC', undefined, { timeout: 3000 }),
    );

    expect(
      await screen.findByText('Storage Wars', undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(withinRow('Drama').getByText('100% match')).toBeInTheDocument();
    expect(
      withinRow('Reality').getByText('Not in library'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/has no listings for Saturday/),
    ).toBeInTheDocument();

    // Send the unmatched title to a smart collection instead of flex.
    await user.click(withinRow('Reality').getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Reality TV' }));
    await waitFor(
      () =>
        expect(lastPreviewRequest()?.options.overrides).toEqual({
          'storage wars': {
            type: 'smart-collection',
            smartCollectionId: CollectionId,
          },
        }),
      { timeout: 3000 },
    );

    expect(screen.getByRole('textbox', { name: 'Channel name' })).toHaveValue(
      'AMC',
    );
    expect(screen.getByRole('textbox', { name: 'Channel number' })).toHaveValue(
      '47',
    );

    await user.click(screen.getByRole('button', { name: 'Create channel' }));
    await waitFor(() => expect(sdk.createGuideMirror).toHaveBeenCalled());
    const [{ body }] = sdk.createGuideMirror.mock.lastCall as [
      { body: { channel: unknown; sourceChannelId: string } },
    ];
    expect(body.sourceChannelId).toBe('AMC.us');
    expect(body.channel).toEqual({ name: 'AMC', number: 47 });
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith({
        to: '/channels/$channelId',
        params: { channelId: 'new-channel' },
      }),
    );
  });

  test('shows why the preview failed', async () => {
    sdk.previewGuideMirror.mockRejectedValue(new Error('nope'));
    const { user } = renderWithProviders(<CopyCableChannelPage />);
    await user.click(await screen.findByRole('combobox', { name: 'Source' }));
    await user.click(
      await screen.findByRole('option', { name: 'My provider' }),
    );
    await user.click(
      await screen.findByText('History', undefined, { timeout: 3000 }),
    );
    expect(
      await screen.findByText('The preview could not be built', undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Create channel' }),
    ).toBeDisabled();
  });
});
