import type { GuideAiring, GuideSourceChannel } from '@tunarr/types/api';
import { GuideAiringSchema, GuideSourceChannelSchema } from '@tunarr/types/api';
import { inject, injectable } from 'inversify';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { z } from 'zod/v4';
import type { GlobalOptions } from '../../globals.ts';
import { KEYS } from '../../types/inject.ts';
import { fileExists } from '../../util/fsUtil.ts';

export const GuideSourcesFolderName = 'guide-sources';

const ChannelsFile = 'channels.json';
const ProgrammesFolder = 'programmes';
const UploadFile = 'upload.xmltv';

function channelFileName(channelId: string) {
  return `${createHash('sha1').update(channelId).digest('hex')}.json`;
}

/**
 * The on-disk cache of a guide source's listings
 * (`<databaseDirectory>/guide-sources/<sourceId>/`): its channels, each
 * channel's airings, and an uploaded XMLTV file when there is one.
 */
@injectable()
export class GuideListingsStore {
  constructor(
    @inject(KEYS.GlobalOptions) private globalOptions: GlobalOptions,
  ) {}

  private sourceDir(sourceId: string) {
    return path.join(
      this.globalOptions.databaseDirectory,
      GuideSourcesFolderName,
      sourceId,
    );
  }

  async readChannels(sourceId: string): Promise<GuideSourceChannel[]> {
    const file = path.join(this.sourceDir(sourceId), ChannelsFile);
    if (!(await fileExists(file))) {
      return [];
    }
    const parsed = GuideSourceChannelSchema.array().safeParse(
      JSON.parse(await fs.readFile(file, 'utf-8')),
    );
    return parsed.success ? parsed.data : [];
  }

  async readAirings(
    sourceId: string,
    channelId: string,
  ): Promise<GuideAiring[] | undefined> {
    const file = path.join(
      this.sourceDir(sourceId),
      ProgrammesFolder,
      channelFileName(channelId),
    );
    if (!(await fileExists(file))) {
      return;
    }
    const parsed = z
      .array(GuideAiringSchema)
      .safeParse(JSON.parse(await fs.readFile(file, 'utf-8')));
    return parsed.success ? parsed.data : undefined;
  }

  async writeAirings(
    sourceId: string,
    channelId: string,
    airings: GuideAiring[],
  ) {
    const dir = path.join(this.sourceDir(sourceId), ProgrammesFolder);
    await fs.mkdir(dir, { recursive: true });
    await writeAtomically(
      path.join(dir, channelFileName(channelId)),
      JSON.stringify(airings),
    );
  }

  async writeChannels(sourceId: string, channels: GuideSourceChannel[]) {
    const dir = this.sourceDir(sourceId);
    await fs.mkdir(dir, { recursive: true });
    await writeAtomically(
      path.join(dir, ChannelsFile),
      JSON.stringify(channels),
    );
  }

  /**
   * Replaces every cached listing of a source at once: `write` fills a
   * staging folder, which then takes the place of the old cache. An upload
   * kept in the old folder survives.
   */
  async replaceAll(
    sourceId: string,
    write: (staging: {
      writeChannels: (channels: GuideSourceChannel[]) => Promise<void>;
      writeAirings: (
        channelId: string,
        airings: GuideAiring[],
      ) => Promise<void>;
    }) => Promise<void>,
  ) {
    const dir = this.sourceDir(sourceId);
    const staging = `${dir}.staging`;
    await fs.rm(staging, { recursive: true, force: true });
    await fs.mkdir(path.join(staging, ProgrammesFolder), { recursive: true });
    try {
      await write({
        writeChannels: (channels) =>
          fs.writeFile(
            path.join(staging, ChannelsFile),
            JSON.stringify(channels),
          ),
        writeAirings: (channelId, airings) =>
          fs.writeFile(
            path.join(staging, ProgrammesFolder, channelFileName(channelId)),
            JSON.stringify(airings),
          ),
      });
      const upload = path.join(dir, UploadFile);
      if (await fileExists(upload)) {
        await fs.rename(upload, path.join(staging, UploadFile));
      }
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rename(staging, dir);
    } catch (e) {
      await fs.rm(staging, { recursive: true, force: true });
      throw e;
    }
  }

  async writeUpload(sourceId: string, bytes: Buffer) {
    const dir = this.sourceDir(sourceId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, UploadFile), bytes);
  }

  async openUpload(sourceId: string): Promise<Readable | undefined> {
    const file = path.join(this.sourceDir(sourceId), UploadFile);
    if (!(await fileExists(file))) {
      return;
    }
    return createReadStream(file);
  }

  async clear(sourceId: string) {
    await fs.rm(this.sourceDir(sourceId), { recursive: true, force: true });
  }
}

async function writeAtomically(file: string, contents: string) {
  const temp = `${file}.tmp`;
  await fs.writeFile(temp, contents);
  await fs.rename(temp, file);
}
