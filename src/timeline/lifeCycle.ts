import type { Nullable } from 'aidly';
import {
  SyncHook,
  AsyncHook,
  SyncWaterfallHook,
  PluginSystem,
  type RefinePlugin,
} from 'hooks-plugin';
import type { TimelineDanmaku } from './danmaku';
import type { TimelineManager, TimelineOptions } from './manager';

export function createTimelineDanmakuLifeCycle<D>() {
  return new PluginSystem({
    hide: new SyncHook<[D]>(),
    show: new SyncHook<[D]>(),
    pause: new SyncHook<[D]>(),
    resume: new SyncHook<[D]>(),
    createNode: new SyncHook<[D, HTMLElement]>(),
    appendNode: new SyncHook<[D, HTMLElement]>(),
    removeNode: new SyncHook<[D, HTMLElement]>(),
    beforeDestroy: new AsyncHook<[D, unknown]>(),
    destroyed: new SyncHook<[D, unknown]>(),
  });
}

/**
 * The same hooks a push manager has, minus those of pushing: a `$` hook
 * fires for every danmaku, the rest for the manager.
 */
export function createTimelineManagerLifeCycle<T>() {
  const { lifecycle } = createTimelineDanmakuLifeCycle<TimelineDanmaku<T>>();
  return new PluginSystem({
    $show: lifecycle.show,
    $hide: lifecycle.hide,
    $pause: lifecycle.pause,
    $resume: lifecycle.resume,
    $createNode: lifecycle.createNode,
    $appendNode: lifecycle.appendNode,
    $removeNode: lifecycle.removeNode,
    $beforeDestroy: lifecycle.beforeDestroy,
    $destroyed: lifecycle.destroyed,
    format: new SyncHook<[]>(),
    show: new SyncHook<[]>(),
    hide: new SyncHook<[]>(),
    clear: new SyncHook<[]>(),
    mount: new SyncHook<[HTMLElement]>(),
    unmount: new SyncHook<[HTMLElement | null]>(),
    init: new SyncHook<[manager: TimelineManager<T>]>(),
    updateOptions: new SyncHook<
      [Partial<TimelineOptions>, Nullable<keyof TimelineOptions>]
    >(),
    willRender: new SyncWaterfallHook<{
      prevent: boolean;
      danmaku: TimelineDanmaku<T>;
      trackIndex: number;
    }>(),
  });
}

export type TimelineManagerLifeCycle<T> = ReturnType<
  typeof createTimelineManagerLifeCycle<T>
>;

export type TimelineDanmakuPlugin<T> = RefinePlugin<
  ReturnType<
    typeof createTimelineDanmakuLifeCycle<TimelineDanmaku<T>>
  >['lifecycle']
>;

export type TimelinePlugin<T> = RefinePlugin<
  TimelineManagerLifeCycle<T>['lifecycle']
>;
