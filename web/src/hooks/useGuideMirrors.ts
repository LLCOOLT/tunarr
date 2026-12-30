import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  CreateGuideSourceRequest,
  CreateMirrorRequest,
  GuideMirror,
  GuideSource,
  GuideSourceChannel,
  MirrorBuildSummary,
  MirrorOptions,
  MirrorPreviewRequest,
  MirrorPreviewResponse,
  PlexGuideLineup,
} from '@tunarr/types/api';
import {
  GuideMirrorSchema,
  GuideSourceChannelSchema,
  GuideSourceSchema,
  MirrorBuildSummarySchema,
  MirrorPreviewResponseSchema,
  PlexGuideLineupSchema,
} from '@tunarr/types/api';
import { isEqual } from 'lodash-es';
import { useDebounceValue } from 'usehooks-ts';
import {
  createGuideMirror,
  createGuideSource,
  deleteGuideMirror,
  deleteGuideSource,
  getChannelGuideMirror,
  getGuideMirrors,
  getGuideSourceChannels,
  getGuideSources,
  getPlexGuideLineups,
  previewGuideMirror,
  refreshGuideSource,
  resyncGuideMirror,
  updateGuideMirror,
  uploadGuideSourceFile,
} from '../generated/sdk.gen.ts';
import { invalidateTaggedQueries } from '../helpers/queryUtil.ts';

const SourcesKey = ['guide-sources'];
const MirrorsKey = ['guide-mirrors'];

// OpenAPI widens some enums and unions; each response is read back through
// its schema.

export function useGuideSources() {
  return useQuery({
    queryKey: SourcesKey,
    queryFn: async ({ signal }): Promise<GuideSource[]> => {
      const { data } = await getGuideSources({ signal, throwOnError: true });
      return GuideSourceSchema.array().parse(data);
    },
  });
}

export function useGuideSourceChannels(
  sourceId: string | undefined,
  query: string,
) {
  const [q] = useDebounceValue(query.trim(), 250);
  return useQuery({
    queryKey: [...SourcesKey, sourceId, 'channels', q],
    queryFn: async ({ signal }): Promise<GuideSourceChannel[]> => {
      if (!sourceId) {
        return [];
      }
      const { data } = await getGuideSourceChannels({
        path: { id: sourceId },
        query: q.length > 0 ? { q } : {},
        signal,
        throwOnError: true,
      });
      return GuideSourceChannelSchema.array().parse(data);
    },
    enabled: sourceId !== undefined,
    placeholderData: keepPreviousData,
  });
}

export function usePlexGuideLineups(
  request: {
    mediaSourceId: string;
    country: string;
    postalCode: string;
  } | null,
) {
  return useQuery({
    queryKey: [...SourcesKey, 'plex-lineups', request],
    queryFn: async ({ signal }): Promise<PlexGuideLineup[]> => {
      if (!request) {
        return [];
      }
      const { data } = await getPlexGuideLineups({
        query: request,
        signal,
        throwOnError: true,
      });
      return PlexGuideLineupSchema.array().parse(data);
    },
    enabled: request !== null,
    retry: false,
  });
}

export function useCreateGuideSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      request: CreateGuideSourceRequest,
    ): Promise<GuideSource> => {
      const { data } = await createGuideSource({
        body: request,
        throwOnError: true,
      });
      return GuideSourceSchema.parse(data);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SourcesKey }),
  });
}

/** Reads a file as base64, without the data-URL prefix. */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Read failed'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}

export function useUploadGuideFile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      sourceId,
      file,
    }: {
      sourceId: string;
      file: File;
    }): Promise<GuideSource> => {
      const { data } = await uploadGuideSourceFile({
        path: { id: sourceId },
        body: { fileName: file.name, contentBase64: await fileToBase64(file) },
        throwOnError: true,
      });
      return GuideSourceSchema.parse(data);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SourcesKey }),
  });
}

export function useRefreshGuideSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sourceId: string): Promise<GuideSource> => {
      const { data } = await refreshGuideSource({
        path: { id: sourceId },
        throwOnError: true,
      });
      return GuideSourceSchema.parse(data);
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: SourcesKey }),
        queryClient.invalidateQueries({ queryKey: MirrorsKey }),
      ]),
  });
}

export function useDeleteGuideSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sourceId: string) => {
      await deleteGuideSource({ path: { id: sourceId }, throwOnError: true });
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: SourcesKey }),
        queryClient.invalidateQueries({ queryKey: MirrorsKey }),
      ]),
  });
}

/** What a mirror of a source channel would air, rebuilt as options change. */
export function useMirrorPreview(request: MirrorPreviewRequest | null) {
  const [settled] = useDebounceValue(request, 400, { equalityFn: isEqual });
  return useQuery({
    queryKey: [...MirrorsKey, 'preview', settled],
    queryFn: async (): Promise<MirrorPreviewResponse> => {
      if (!settled) {
        throw new Error('Nothing to preview');
      }
      const { data } = await previewGuideMirror({
        body: settled,
        throwOnError: true,
      });
      return MirrorPreviewResponseSchema.parse(data);
    },
    enabled: settled !== null,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useGuideMirrors() {
  return useQuery({
    queryKey: MirrorsKey,
    queryFn: async ({ signal }): Promise<GuideMirror[]> => {
      const { data } = await getGuideMirrors({ signal, throwOnError: true });
      return GuideMirrorSchema.array().parse(data);
    },
  });
}

export function useChannelGuideMirror(channelId: string) {
  return useQuery({
    queryKey: [...MirrorsKey, 'channel', channelId],
    queryFn: async ({ signal }): Promise<GuideMirror | null> => {
      const { data } = await getChannelGuideMirror({
        path: { id: channelId },
        signal,
        throwOnError: true,
      });
      return GuideMirrorSchema.nullable().parse(data ?? null);
    },
  });
}

export function useCreateGuideMirror() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: CreateMirrorRequest) => {
      const { data } = await createGuideMirror({
        body: request,
        throwOnError: true,
      });
      return {
        channelId: data.channel.id,
        mirror: GuideMirrorSchema.parse(data.mirror),
      };
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: MirrorsKey }),
        queryClient.invalidateQueries({
          predicate: invalidateTaggedQueries('Channels'),
        }),
      ]),
  });
}

// A rebuilt schedule changes the channel's lineup and guide.
function invalidateMirrorAndChannel(
  queryClient: ReturnType<typeof useQueryClient>,
) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: MirrorsKey }),
    queryClient.invalidateQueries({
      predicate: invalidateTaggedQueries('Channels'),
    }),
  ]);
}

export function useUpdateGuideMirror() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      mirrorId,
      options,
    }: {
      mirrorId: string;
      options: MirrorOptions;
    }): Promise<GuideMirror> => {
      const { data } = await updateGuideMirror({
        path: { id: mirrorId },
        body: { options },
        throwOnError: true,
      });
      return GuideMirrorSchema.parse(data);
    },
    onSettled: () => invalidateMirrorAndChannel(queryClient),
  });
}

export function useResyncGuideMirror() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (mirrorId: string): Promise<MirrorBuildSummary> => {
      const { data } = await resyncGuideMirror({
        path: { id: mirrorId },
        throwOnError: true,
      });
      return MirrorBuildSummarySchema.parse(data);
    },
    // A failed resync records its error on the mirror.
    onSettled: () => invalidateMirrorAndChannel(queryClient),
  });
}

export function useDeleteGuideMirror() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (mirrorId: string) => {
      await deleteGuideMirror({ path: { id: mirrorId }, throwOnError: true });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: MirrorsKey }),
  });
}
