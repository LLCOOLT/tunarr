import type { UpdateChannelProgrammingRequest } from '@tunarr/types/api';
import {
  StrictRandomSlotScheduleSchema,
  StrictTimeSlotScheduleSchema,
} from '@tunarr/types/api';
import { inject, injectable } from 'inversify';
import type { UpdateLineupResult } from '../../db/channel/LineupRepository.ts';
import type { IChannelDB } from '../../db/interfaces/IChannelDB.ts';
import { KEYS } from '../../types/inject.ts';
import type { Nullable } from '../../types/util.ts';
import type { ChannelLineupLock } from '../ChannelLineupLock.ts';
import { SlotCycleBoundaryService } from './SlotCycleBoundaryService.ts';
import { validateSlotGroups } from './slotGroupValidator.ts';

export type SanitizedProgramming =
  | { valid: true; request: UpdateChannelProgrammingRequest }
  | { valid: false; message: string };

/**
 * Validates a slot schedule the way a user save does: the strict schedule
 * schema, then slot-group validation, whose sanitized slots (linkMode
 * stripped from slots without an iterationGroup) are what gets persisted, so
 * an invalid group cannot be saved and then regenerated badly by
 * RegenerateChannelLineupCommand. A manual request passes through.
 */
export function sanitizeProgrammingRequest(
  request: UpdateChannelProgrammingRequest,
): SanitizedProgramming {
  switch (request.type) {
    case 'manual':
      return { valid: true, request };
    case 'time': {
      const strict = StrictTimeSlotScheduleSchema.safeParse(request.schedule);
      if (!strict.success) {
        return {
          valid: false,
          message: strict.error.issues.map((issue) => issue.message).join('; '),
        };
      }
      const groups = validateSlotGroups(request.schedule.slots, {
        scheduleType: 'time',
      });
      if (!groups.valid) {
        return { valid: false, message: groups.errors.join('; ') };
      }
      return {
        valid: true,
        request: {
          ...request,
          schedule: { ...request.schedule, slots: groups.sanitizedSlots },
        },
      };
    }
    case 'random': {
      const strict = StrictRandomSlotScheduleSchema.safeParse(request.schedule);
      if (!strict.success) {
        return {
          valid: false,
          message: strict.error.issues.map((issue) => issue.message).join('; '),
        };
      }
      const groups = validateSlotGroups(request.schedule.slots, {
        scheduleType: 'random',
      });
      if (!groups.valid) {
        return { valid: false, message: groups.errors.join('; ') };
      }
      return {
        valid: true,
        request: {
          ...request,
          schedule: { ...request.schedule, slots: groups.sanitizedSlots },
        },
      };
    }
  }
}

/**
 * The write half of `POST /channels/:id/programming`, shared with callers
 * that save a schedule on the user's behalf (guide mirrors). Pass a request
 * that {@link sanitizeProgrammingRequest} accepted.
 */
@injectable()
export class SlotProgrammingSaver {
  constructor(
    @inject(KEYS.ChannelLineupLock) private lineupLock: ChannelLineupLock,
    @inject(KEYS.ChannelDB) private channelDB: IChannelDB,
    @inject(SlotCycleBoundaryService)
    private cycleBoundary: Pick<SlotCycleBoundaryService, 'initializeChannel'>,
  ) {}

  // One lock across the save and the first cycle build, so nothing reads or
  // rewrites the lineup between the two writes.
  save(
    channelId: string,
    request: UpdateChannelProgrammingRequest,
  ): Promise<Nullable<UpdateLineupResult>> {
    return this.lineupLock.run(channelId, async () => {
      const saved = await this.channelDB.updateLineup(channelId, request);

      if (!saved?.rebuildEachCycle) {
        return saved;
      }

      // What the save wrote is a single pass of the schedule. Replace it with
      // the channel's first cycles, which also moves its start time to the
      // start of the cycle.
      await this.cycleBoundary.initializeChannel(channelId);

      // Those programs cover only the replaced pass, and the cycles can air
      // programs outside it, so the response reloads the lineup.
      return { ...saved, materializedPrograms: undefined };
    });
  }
}
