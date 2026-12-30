import {
  CreateGuideSourceRequestSchema,
  CreateMirrorRequestSchema,
  GuideMirrorSchema,
  GuideSourceChannelSchema,
  GuideSourceSchema,
  MirrorBuildSummarySchema,
  MirrorPreviewRequestSchema,
  MirrorPreviewResponseSchema,
  PlexGuideLineupSchema,
  UpdateGuideSourceRequestSchema,
  UpdateMirrorRequestSchema,
  UploadGuideFileRequestSchema,
} from '@tunarr/types/api';
import { ChannelSchema } from '@tunarr/types/schemas';
import type { FastifyReply } from 'fastify';
import { inject, injectable } from 'inversify';
import { z } from 'zod/v4';
import {
  GuideMirrorNotFoundError,
  GuideMirrorService,
} from '../services/guide-mirror/GuideMirrorService.ts';
import {
  GuideSourceNotFoundError,
  GuideSourceService,
} from '../services/guide-mirror/GuideSourceService.ts';
import { findBadRequestError } from '../types/errors.ts';
import type { RouterPluginAsyncCallback } from '../types/serverType.js';
import type { ApiController } from './ApiController.ts';

const MessageSchema = z.object({ message: z.string() });
const IdParams = z.object({ id: z.string() });
const ErrorResponses = {
  400: MessageSchema,
  404: MessageSchema,
  500: MessageSchema,
} as const;

// Uploads are base64 in JSON, a third larger than the file.
const UploadBodyLimit = 700 * 1024 * 1024;

/**
 * Guide sources and the channels that mirror them
 * (plans/cable-channel-mirrors.md).
 */
@injectable()
export class GuideMirrorApiController implements ApiController {
  constructor(
    @inject(GuideSourceService) private sources: GuideSourceService,
    @inject(GuideMirrorService) private mirrors: GuideMirrorService,
  ) {}

  // eslint-disable-next-line @typescript-eslint/require-await
  mount: RouterPluginAsyncCallback = async (fastify) => {
    // A missing record is a 404 and a known bad request a 400, each with its
    // reason; anything else is a 500 whose message is still shown.
    const sendError = (
      err: unknown,
      res: FastifyReply,
      log: { error: (e: unknown, msg: string) => void },
      what: string,
    ) => {
      if (
        err instanceof GuideSourceNotFoundError ||
        err instanceof GuideMirrorNotFoundError
      ) {
        return res.status(404).send({ message: err.message });
      }
      const badRequest = findBadRequestError(err);
      if (badRequest) {
        return res.status(400).send({ message: badRequest.message });
      }
      log.error(err, what);
      const message = err instanceof Error ? err.message : 'Unknown error';
      return res.status(500).send({ message });
    };

    fastify.get(
      '/guide-sources',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'GetGuideSources',
          description: 'List configured guide sources',
          response: { 200: GuideSourceSchema.array() },
        },
      },
      async (_req, res) => res.send(await this.sources.list()),
    );

    fastify.post(
      '/guide-sources',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'CreateGuideSource',
          description:
            'Add an XMLTV or Plex (experimental) guide source and refresh it',
          body: CreateGuideSourceRequestSchema,
          response: { 201: GuideSourceSchema, ...ErrorResponses },
        },
      },
      async (req, res) => {
        try {
          return res.status(201).send(await this.sources.create(req.body));
        } catch (err) {
          return sendError(err, res, req.log, 'Creating guide source failed');
        }
      },
    );

    fastify.get(
      '/guide-sources/plex/lineups',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'GetPlexGuideLineups',
          description:
            "Plex guide lineups for a postal code, through a Plex media source (experimental, unverified against Plex's service)",
          querystring: z.object({
            mediaSourceId: z.string(),
            country: z.string().regex(/^[A-Za-z]{3}$/),
            postalCode: z.string().min(1),
          }),
          response: { 200: PlexGuideLineupSchema.array(), ...ErrorResponses },
        },
      },
      async (req, res) => {
        try {
          return res.send(
            await this.sources.plexLineups(
              req.query.mediaSourceId,
              req.query.country,
              req.query.postalCode,
            ),
          );
        } catch (err) {
          return sendError(err, res, req.log, 'Listing Plex lineups failed');
        }
      },
    );

    fastify.put(
      '/guide-sources/:id',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'UpdateGuideSource',
          params: IdParams,
          body: UpdateGuideSourceRequestSchema,
          response: { 200: GuideSourceSchema, ...ErrorResponses },
        },
      },
      async (req, res) => {
        try {
          return res.send(await this.sources.update(req.params.id, req.body));
        } catch (err) {
          return sendError(err, res, req.log, 'Updating guide source failed');
        }
      },
    );

    fastify.delete(
      '/guide-sources/:id',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'DeleteGuideSource',
          description:
            'Delete a guide source. Mirrors of it are unlinked; their channels keep their schedules.',
          params: IdParams,
          response: { 204: z.void(), 404: MessageSchema },
        },
      },
      async (req, res) => {
        if (!(await this.sources.delete(req.params.id))) {
          return res
            .status(404)
            .send({ message: `Guide source ${req.params.id} not found` });
        }
        return res.status(204).send();
      },
    );

    fastify.post(
      '/guide-sources/:id/upload',
      {
        bodyLimit: UploadBodyLimit,
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'UploadGuideSourceFile',
          description:
            "Replace an XMLTV source's file (base64, plain or gzipped) and refresh it",
          params: IdParams,
          body: UploadGuideFileRequestSchema,
          response: { 200: GuideSourceSchema, ...ErrorResponses },
        },
      },
      async (req, res) => {
        try {
          const bytes = Buffer.from(req.body.contentBase64, 'base64');
          return res.send(await this.sources.upload(req.params.id, bytes));
        } catch (err) {
          return sendError(err, res, req.log, 'Uploading guide file failed');
        }
      },
    );

    fastify.post(
      '/guide-sources/:id/refresh',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'RefreshGuideSource',
          description:
            'Fetch the listings again, then resync the mirrors that keep in sync',
          params: IdParams,
          response: { 200: GuideSourceSchema, ...ErrorResponses },
        },
      },
      async (req, res) => {
        try {
          const source = await this.sources.refresh(req.params.id);
          if (source.lastRefreshError === null) {
            await this.mirrors.resyncSource(source.id);
          }
          return res.send(source);
        } catch (err) {
          return sendError(err, res, req.log, 'Refreshing guide source failed');
        }
      },
    );

    fastify.get(
      '/guide-sources/:id/channels',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'GetGuideSourceChannels',
          description: "A guide source's channels, filtered by name or number",
          params: IdParams,
          querystring: z.object({ q: z.string().optional() }),
          response: {
            200: GuideSourceChannelSchema.array(),
            ...ErrorResponses,
          },
        },
      },
      async (req, res) => {
        try {
          return res.send(
            await this.sources.channels(req.params.id, req.query.q),
          );
        } catch (err) {
          return sendError(err, res, req.log, 'Listing source channels failed');
        }
      },
    );

    fastify.post(
      '/guide-mirrors/preview',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'PreviewGuideMirror',
          description:
            'Match a source channel against the library and show the slots a mirror would create',
          body: MirrorPreviewRequestSchema,
          response: { 200: MirrorPreviewResponseSchema, ...ErrorResponses },
        },
      },
      async (req, res) => {
        try {
          return res.send(await this.mirrors.preview(req.body));
        } catch (err) {
          return sendError(err, res, req.log, 'Mirror preview failed');
        }
      },
    );

    fastify.get(
      '/guide-mirrors',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'GetGuideMirrors',
          response: { 200: GuideMirrorSchema.array() },
        },
      },
      async (_req, res) => res.send(await this.mirrors.list()),
    );

    fastify.post(
      '/guide-mirrors',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'CreateGuideMirror',
          description: "Create a channel that follows a source channel's guide",
          body: CreateMirrorRequestSchema,
          response: {
            201: z.object({
              channel: ChannelSchema,
              mirror: GuideMirrorSchema,
            }),
            ...ErrorResponses,
          },
        },
      },
      async (req, res) => {
        try {
          return res.status(201).send(await this.mirrors.create(req.body));
        } catch (err) {
          return sendError(err, res, req.log, 'Creating mirror failed');
        }
      },
    );

    fastify.get(
      '/channels/:id/guide-mirror',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'GetChannelGuideMirror',
          description: 'The mirror a channel follows, if any',
          params: IdParams,
          response: { 200: GuideMirrorSchema.nullable() },
        },
      },
      async (req, res) =>
        res.send((await this.mirrors.forChannel(req.params.id)) ?? null),
    );

    fastify.put(
      '/guide-mirrors/:id',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'UpdateGuideMirror',
          description:
            "Change a mirror's remaps, fallback or options, and rebuild its schedule",
          params: IdParams,
          body: UpdateMirrorRequestSchema,
          response: { 200: GuideMirrorSchema, ...ErrorResponses },
        },
      },
      async (req, res) => {
        try {
          return res.send(
            await this.mirrors.update(req.params.id, req.body.options),
          );
        } catch (err) {
          return sendError(err, res, req.log, 'Updating mirror failed');
        }
      },
    );

    fastify.post(
      '/guide-mirrors/:id/resync',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'ResyncGuideMirror',
          description: "Rebuild a mirror's schedule from the cached listings",
          params: IdParams,
          response: { 200: MirrorBuildSummarySchema, ...ErrorResponses },
        },
      },
      async (req, res) => {
        try {
          return res.send(await this.mirrors.resync(req.params.id));
        } catch (err) {
          return sendError(err, res, req.log, 'Resyncing mirror failed');
        }
      },
    );

    fastify.delete(
      '/guide-mirrors/:id',
      {
        schema: {
          tags: ['Guide Mirrors'],
          operationId: 'DeleteGuideMirror',
          description: 'Unlink a mirror. The channel keeps its schedule.',
          params: IdParams,
          response: { 204: z.void(), 404: MessageSchema },
        },
      },
      async (req, res) => {
        if (!(await this.mirrors.delete(req.params.id))) {
          return res
            .status(404)
            .send({ message: `Guide mirror ${req.params.id} not found` });
        }
        return res.status(204).send();
      },
    );
  };
}
