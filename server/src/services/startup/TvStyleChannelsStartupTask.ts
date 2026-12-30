import { inject, injectable } from 'inversify';
import { InjectLogger } from '../../util/inject.ts';
import type { Logger } from '../../util/logging/LoggerFactory.ts';
import { TvStyleChannelService } from '../scheduling/TvStyleChannelService.ts';
import { ChannelLineupMigratorStartupTask } from './ChannelLineupMigratorStartupTask.ts';
import { SimpleStartupTask } from './IStartupTask.ts';

/**
 * Runs the "Make channels TV-style automatically" passes once the lineup
 * files are on the current schema.
 *
 * The passes build cycles through the worker pool, which StartupService only
 * starts after every startup task has finished, so waiting for them here
 * would hold up startup until the pool's queue retries gave up. They run in
 * the background instead, as the startup run of the slot cycle task does, and
 * queue for the pool once it is up.
 */
@injectable()
export class TvStyleChannelsStartupTask extends SimpleStartupTask {
  id = TvStyleChannelsStartupTask.name;
  dependencies = [ChannelLineupMigratorStartupTask.name];

  @InjectLogger() declare private readonly logger: Logger;

  constructor(
    @inject(TvStyleChannelService)
    private readonly tvStyleChannelService: TvStyleChannelService,
  ) {
    super();
  }

  getPromise(): Promise<void> {
    this.tvStyleChannelService
      .runUpgradePasses()
      .catch((e) =>
        this.logger.error(e, 'Error making channels TV-style at startup'),
      );
    return Promise.resolve();
  }
}
