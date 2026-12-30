import type { IChannelDB } from '@/db/interfaces/IChannelDB.js';
import type { ChannelLineupLock } from '@/services/ChannelLineupLock.js';
import type {
  TimeSlotSchedule,
  UpdateChannelProgrammingRequest,
} from '@tunarr/types/api';
import { describe, expect, test, vi } from 'vitest';
import {
  sanitizeProgrammingRequest,
  SlotProgrammingSaver,
} from './SlotProgrammingSaver.ts';

// The cycle service pulls in the guide service and, through it, the DI
// container.
vi.mock('./SlotCycleBoundaryService.ts', () => ({
  SlotCycleBoundaryService: class {},
}));

const Hour = 3_600_000;

const schedule = (slots: TimeSlotSchedule['slots']): TimeSlotSchedule => ({
  type: 'time',
  period: 'day',
  flexPreference: 'end',
  latenessMs: 0,
  maxDays: 7,
  padMs: 1,
  timeZoneOffset: 0,
  slots,
});

const timeRequest = (
  slots: TimeSlotSchedule['slots'],
): UpdateChannelProgrammingRequest => ({
  type: 'time',
  programs: [],
  schedule: schedule(slots),
});

describe('sanitizeProgrammingRequest', () => {
  test('passes a manual request through', () => {
    const request: UpdateChannelProgrammingRequest = {
      type: 'manual',
      programs: [],
      lineup: [],
    };
    expect(sanitizeProgrammingRequest(request)).toEqual({
      valid: true,
      request,
    });
  });

  test('rejects a time schedule without slots', () => {
    const result = sanitizeProgrammingRequest(timeRequest([]));
    expect(result.valid).toBe(false);
  });

  test('strips a link mode from a slot outside any group', () => {
    const result = sanitizeProgrammingRequest(
      timeRequest([
        { type: 'flex', startTime: 0 },
        {
          type: 'show',
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          showId: 'show',
          order: 'next',
          direction: 'asc',
          seasonFilter: [],
          seasonExcludeFilter: [],
          startTime: 2 * Hour,
          linkMode: 'continue',
        },
      ]),
    );
    expect(result.valid).toBe(true);
    const slot =
      result.valid && result.request.type === 'time'
        ? result.request.schedule.slots[1]
        : undefined;
    expect(slot).toBeDefined();
    expect(
      slot && 'linkMode' in slot ? slot.linkMode : undefined,
    ).toBeUndefined();
  });
});

describe('SlotProgrammingSaver', () => {
  function makeSaver(rebuildEachCycle: boolean) {
    const events: string[] = [];
    const lock = {
      run: vi.fn(async <T>(id: string, fn: () => Promise<T>) => {
        events.push(`lock:${id}`);
        const out = await fn();
        events.push('unlock');
        return out;
      }),
    };
    const channelDB = {
      updateLineup: vi.fn(() => {
        events.push('updateLineup');
        return Promise.resolve({
          rebuildEachCycle,
          materializedPrograms: { p: {} },
        });
      }),
    };
    const cycleBoundary = {
      initializeChannel: vi.fn(() => {
        events.push('initializeChannel');
        return Promise.resolve();
      }),
    };
    const saver = new SlotProgrammingSaver(
      lock as unknown as ChannelLineupLock,
      channelDB as unknown as IChannelDB,
      cycleBoundary,
    );
    return { saver, events };
  }

  test('builds the first cycles inside the same lock when rebuilding each cycle', async () => {
    const { saver, events } = makeSaver(true);
    const saved = await saver.save(
      'ch',
      timeRequest([{ type: 'flex', startTime: 0 }]),
    );
    expect(events).toEqual([
      'lock:ch',
      'updateLineup',
      'initializeChannel',
      'unlock',
    ]);
    expect(saved?.materializedPrograms).toBeUndefined();
  });

  test('only saves when not rebuilding each cycle', async () => {
    const { saver, events } = makeSaver(false);
    const saved = await saver.save(
      'ch',
      timeRequest([{ type: 'flex', startTime: 0 }]),
    );
    expect(events).toEqual(['lock:ch', 'updateLineup', 'unlock']);
    expect(saved?.materializedPrograms).toEqual({ p: {} });
  });
});
