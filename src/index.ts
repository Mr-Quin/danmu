import { assert } from 'aidly';
import { Manager } from './manager';
import type { CreateOption } from './types';
import {
  TimelineManager,
  type TimelineOptions,
  type FrameScheduler,
} from './timeline/manager';
import type { TimelinePlugin } from './timeline/lifeCycle';

const formatOptions = <T>(options?: CreateOption<T>) => {
  const newOptions = Object.assign(
    {
      gap: 0,
      rate: 1,
      limits: {},
      interval: 500,
      mode: 'strict',
      direction: 'right',
      trackHeight: '20%',
      durationRange: [4000, 6000],
    },
    options,
  );
  assert(newOptions.gap >= 0, 'Gap must be greater than or equal to 0');
  if (typeof newOptions.limits.stash !== 'number') {
    newOptions.limits.stash = Infinity;
  }
  return newOptions;
};

export function create<
  T extends unknown,
  S extends Record<any, unknown> = Record<PropertyKey, unknown>,
>(options?: CreateOption<T>) {
  const opts = formatOptions<T>(options);
  const manager = new Manager<T, S>(opts);
  if (opts.plugin) {
    const plugins = Array.isArray(opts.plugin) ? opts.plugin : [opts.plugin];
    for (const plugin of plugins) {
      manager.use(plugin);
    }
    manager.pluginSystem.lifecycle.init.emit(manager);
  }
  return manager;
}

export type CreateTimelineOption<T> = Partial<TimelineOptions> & {
  plugin?: TimelinePlugin<T> | Array<TimelinePlugin<T>>;
  frames?: FrameScheduler;
};

/**
 * Creates a manager that shows danmaku by media time: hand it every item
 * with `setTimeline` and a media clock with `setClock`.
 */
export function createTimeline<T extends unknown>(
  options: CreateTimelineOption<T> = {},
) {
  const { plugin, frames, ...rest } = options;
  const opts: TimelineOptions = Object.assign(
    {
      gap: 0,
      rate: 1,
      overlap: 0,
      limits: {},
      seed: 1,
      duration: 5000,
      fixedDuration: 5000,
      direction: 'right',
      distribution: 'random',
      trackHeight: '20%',
    },
    rest,
  );
  assert(opts.duration > 0, 'Duration must be greater than 0');
  const manager = new TimelineManager<T>(opts, frames);
  if (plugin) {
    for (const p of Array.isArray(plugin) ? plugin : [plugin]) {
      manager.use(p);
    }
  }
  manager.pluginSystem.lifecycle.init.emit(manager);
  return manager;
}

export type { Track } from './track';
export type { Manager } from './manager';
export type { HookOn, HooksOn, Plugin, HookType } from 'hooks-plugin';
export type {
  Mode,
  Distribution,
  Speed,
  StyleKey,
  Position,
  PushOptions,
  PushFlexOptions,
  Location,
  ValueType,
  Direction,
  Danmaku,
  DanmakuType,
  DanmakuPlugin,
  ManagerPlugin,
  ManagerOptions,
  CreateOption,
} from './types';
export { layoutTimeline, scrollX } from './timeline/layout';
export { visibleAt } from './timeline/visibleAt';
export type {
  LayoutItem,
  LayoutOptions,
  Placement,
  ScrollKind,
  FixedKind,
  TimelineLayout,
} from './timeline/layout';
export type { TimelineManager } from './timeline/manager';
export type {
  TimelineOptions,
  TimelineItem,
  TimelineClock,
  FrameScheduler,
} from './timeline/manager';
export type { TimelineDanmaku, TimelineState } from './timeline/danmaku';
export type {
  TimelinePlugin,
  TimelineDanmakuPlugin,
} from './timeline/lifeCycle';
