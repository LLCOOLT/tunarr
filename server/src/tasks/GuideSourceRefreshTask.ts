import { inject, injectable } from 'inversify';
import { GuideMirrorService } from '../services/guide-mirror/GuideMirrorService.ts';
import { GuideSourceService } from '../services/guide-mirror/GuideSourceService.ts';
import { SimpleTask } from './Task.ts';
import { simpleTaskDef } from './TaskRegistry.ts';

const HourMs = 60 * 60 * 1000;

/**
 * Refreshes guide sources whose refresh interval has passed, then resyncs
 * the mirrors that keep in sync with them (plans/cable-channel-mirrors.md,
 * "Keep in sync"). Runs hourly; each source keeps its own interval.
 */
@injectable()
@simpleTaskDef({
  description:
    'Refreshes guide sources and rebuilds the channels that mirror them.',
})
export class GuideSourceRefreshTask extends SimpleTask {
  static KEY = Symbol.for(GuideSourceRefreshTask.name);
  static ID = GuideSourceRefreshTask.name;

  public ID = GuideSourceRefreshTask.ID;

  constructor(
    @inject(GuideSourceService) private sources: GuideSourceService,
    @inject(GuideMirrorService) private mirrors: GuideMirrorService,
  ) {
    super();
  }

  protected async runInternal(): Promise<void> {
    const now = Date.now();
    for (const source of await this.sources.list()) {
      // An upload-only source changes only when a new file arrives.
      if (source.config.type === 'xmltv' && !source.config.url) {
        continue;
      }
      const due =
        source.lastRefreshedAt === null ||
        now - source.lastRefreshedAt >= source.refreshHours * HourMs;
      if (!due) {
        continue;
      }
      const refreshed = await this.sources.refresh(source.id);
      if (refreshed.lastRefreshError === null) {
        await this.mirrors.resyncSource(source.id);
      }
    }
  }
}
