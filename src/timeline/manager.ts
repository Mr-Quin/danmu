import { assert, isEmptyObject, type Nullable } from 'aidly';
import { Container } from '../container';
import { ids, setOccludedUrl } from '../utils';
import type {
  AreaOptions,
  Direction,
  Distribution,
  Location,
  StyleKey,
} from '../types';
import {
  layoutTimeline,
  type LayoutItem,
  type Placement,
  type TimelineLayout,
} from './layout';
import { visibleAt } from './visibleAt';
import { TimelineDanmaku, type TimelineState } from './danmaku';
import {
  createTimelineManagerLifeCycle,
  type TimelineDanmakuPlugin,
  type TimelinePlugin,
} from './lifeCycle';

export interface TimelineOptions {
  trackHeight: number | string;
  /** Space kept between scrolling danmaku in a track, px or %. */
  gap: number | string;
  /** Share of a danmaku's width the next one may overlap, from 0. */
  overlap: number;
  distribution: Distribution;
  /** Milliseconds a scrolling danmaku takes to cross, before `rate`. */
  duration: number;
  /** Milliseconds a top or bottom danmaku stays, before `rate`. */
  fixedDuration: number;
  /** Speeds danmaku up: their durations are divided by it. */
  rate: number;
  /** Default direction of scrolling danmaku, as in push mode. */
  direction: Exclude<Direction, 'none'>;
  limits: { view?: number };
  /** Seeds the random distribution, so a layout is the same every time. */
  seed: number;
}

export interface TimelineItem<T> {
  data: T;
  /** Media seconds at which the danmaku appears. */
  time: number;
  /** Width in px the layout reserves; it should match the rendered width. */
  width: number;
  /** @default 'scroll' */
  kind?: 'scroll' | 'top' | 'bottom';
  direction?: Exclude<Direction, 'none'>;
  /** Milliseconds a top or bottom danmaku stays, before `rate`. */
  duration?: number;
  /** Media seconds at which a top or bottom danmaku goes; wins over `duration`. */
  end?: number;
  /** A top or bottom danmaku that shows even when every track is taken. */
  always?: boolean;
  plugin?: TimelineDanmakuPlugin<T>;
}

/** The media time the manager follows, read once per animation frame. */
export interface TimelineClock {
  /** Media seconds. */
  time(): number;
  playing(): boolean;
  /** Playback rate of the media. */
  rate(): number;
}

export interface FrameScheduler {
  request(callback: () => void): number;
  cancel(id: number): void;
  /** Milliseconds, on the same clock as the frames. */
  now(): number;
}

/**
 * Media time the clock may drift from where steady playback puts the
 * animations before they are placed again.
 */
const DRIFT_SEC = 0.15;
/**
 * A playing clock whose time stands still this long is treated as paused.
 * Long enough for browsers that report media time coarsely.
 */
const STALL_MS = 250;

function sameOption(a: unknown, b: unknown) {
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if ((a as any)[key] !== (b as any)[key]) return false;
    }
    return true;
  }
  return a === b;
}

const browserFrames: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (id) => cancelAnimationFrame(id),
  now: () => performance.now(),
};

/**
 * Shows danmaku by media time. The items are laid out once, each on a track
 * and a span of media time; every animation frame the manager reads the
 * clock and keeps a danmaku on screen for each item whose span holds the
 * clock's time minus the offset. So playback, seeking, scrubbing and moving
 * the offset all show the same danmaku in the same places for the same time.
 */
export class TimelineManager<T> {
  public version = __VERSION__;
  public pluginSystem = createTimelineManagerLifeCycle<T>();
  public container = new Container();
  private _items: Array<TimelineItem<T>> = [];
  private _layout: TimelineLayout | null = null;
  private _live = new Map<number, TimelineDanmaku<T>>();
  private _prevented = new Set<number>();
  private _styles: Record<string, string> = Object.create(null);
  private _hidden = false;
  private _clock: TimelineClock | null = null;
  private _offset = 0;
  private _frame: number | null = null;
  private _dirty = true;
  private _shown: TimelineState = { time: Number.NaN, playing: false, rate: 1 };
  private _shownWall = 0;
  private _lastClockTime = Number.NaN;
  private _lastClockMove = 0;
  private _rows: Location[] = [];

  public constructor(
    public options: TimelineOptions,
    public frames: FrameScheduler = browserFrames,
  ) {}

  public get trackCount() {
    return this._rows.length;
  }

  public len() {
    return { view: this._live.size };
  }

  public stats() {
    return {
      total: this._items.length,
      dropped: this._layout ? this._layout.dropped.length : 0,
      view: this._live.size,
    };
  }

  public isShow() {
    return !this._hidden;
  }

  public each(fn: (danmaku: TimelineDanmaku<T>) => unknown | boolean) {
    for (const dm of Array.from(this._live.values())) {
      if (fn(dm) === false) break;
    }
  }

  public setTimeline(items: Array<TimelineItem<T>>) {
    this._items = items;
    this._relayout();
  }

  /** Starts following `clock`, or stops and removes every danmaku. */
  public setClock(clock: TimelineClock | null) {
    this._clock = clock;
    this._dirty = true;
    if (clock) {
      if (this._frame === null) {
        this._frame = this.frames.request(this._tick);
      }
    } else {
      this._stop();
      this._removeAll();
    }
  }

  /** Seconds the danmaku show late; negative shows them early. */
  public setOffset(seconds: number) {
    if (seconds === this._offset) return;
    this._offset = seconds;
    this._dirty = true;
    this._update();
  }

  public mount(parentNode?: HTMLElement | string) {
    if (!parentNode) return;
    if (typeof parentNode === 'string') {
      const res = document.querySelector(parentNode);
      assert(res, `Invalid selector "${parentNode}"`);
      parentNode = res as HTMLElement;
    }
    this.container._mount(parentNode);
    this.format();
    this.pluginSystem.lifecycle.mount.emit(parentNode);
  }

  public unmount() {
    const { parentNode } = this.container;
    this._removeAll();
    this.container._unmount();
    this.pluginSystem.lifecycle.unmount.emit(parentNode);
  }

  /** Measures the stage again and lays the danmaku out for its size. */
  public format() {
    this.container._format();
    const h = this.container._toNumber('height', this.options.trackHeight);
    const rows: Location[] = [];
    for (let i = 0; h > 0 && h * (i + 1) - 1 <= this.container.height; i++) {
      const top = h * i;
      const bottom = h * (i + 1) - 1;
      rows.push({ top, middle: (bottom - top) / 2 + top, bottom });
    }
    this._rows = rows;
    this._relayout();
    this.pluginSystem.lifecycle.format.emit();
  }

  public setArea(size: AreaOptions) {
    if (!isEmptyObject(size)) {
      this.container._updateSize(size);
      this.format();
    }
  }

  public updateOptions(
    newOptions: Partial<TimelineOptions>,
    key?: Nullable<keyof TimelineOptions>,
  ) {
    const changed = (
      Object.keys(newOptions) as Array<keyof TimelineOptions>
    ).filter((k) => !sameOption(this.options[k], newOptions[k]));
    if (changed.length === 0) return;
    this.options = Object.assign(this.options, newOptions);
    if (changed.includes('trackHeight')) {
      this.format();
    } else {
      this._relayout();
    }
    this.pluginSystem.lifecycle.updateOptions.emit(newOptions, key);
  }

  /** Removes the danmaku on screen; those still due come back next frame. */
  public clear() {
    this._removeAll();
    this._dirty = true;
    this.pluginSystem.lifecycle.clear.emit();
  }

  public show() {
    this._hidden = false;
    this.each((dm) => dm.show());
    this.pluginSystem.lifecycle.show.emit();
  }

  public hide() {
    this._hidden = true;
    this.each((dm) => dm.hide());
    this.pluginSystem.lifecycle.hide.emit();
  }

  /** Sets a style on every danmaku, now and later. */
  public setStyle<K extends StyleKey>(key: K, val: CSSStyleDeclaration[K]) {
    if (this._styles[key as string] === val) return;
    this._styles[key as string] = val as string;
    this.each((dm) => dm.setStyle(key, val));
  }

  public setOpacity(opacity: number | string) {
    const value = Math.min(Math.max(Number(opacity), 0), 1);
    this.setStyle('opacity', String(value));
  }

  public updateOccludedUrl(
    url?: string | null,
    el?: HTMLElement | string | null,
  ) {
    setOccludedUrl(this.container, url, el);
  }

  public use(plugin: TimelinePlugin<T> | ((m: this) => TimelinePlugin<T>)) {
    if (typeof plugin === 'function') plugin = plugin(this);
    if (!plugin.name) {
      plugin.name = `__runtime_plugin_${ids.runtime++}__`;
    }
    this.pluginSystem.useRefine(plugin);
    return plugin as TimelinePlugin<T> & { name: string };
  }

  public remove(pluginName: string) {
    this.pluginSystem.remove(pluginName);
  }

  private _stop() {
    if (this._frame !== null) {
      this.frames.cancel(this._frame);
      this._frame = null;
    }
  }

  private _relayout() {
    this._removeAll();
    this._prevented.clear();
    this._layout = null;
    this._dirty = true;
  }

  private _removeAll() {
    const all = Array.from(this._live.values());
    this._live.clear();
    for (const dm of all) {
      dm.destroy();
    }
  }

  private _ensureLayout() {
    if (this._layout) return this._layout;
    const { options } = this;
    const rate = options.rate > 0 ? options.rate : 1;
    const runSec = options.duration / rate / 1000;
    const fixedSec = options.fixedDuration / rate / 1000;
    const items: LayoutItem[] = this._items.map((item, index) =>
      this._toLayoutItem(item, index, rate, fixedSec),
    );
    this._layout = layoutTimeline(items, {
      stageWidth: this.container.width,
      laneCount: this._rows.length,
      fixedLaneCount: this._rows.length,
      runSec,
      fixedSec,
      gap: this.container._toNumber('width', options.gap),
      overlap: options.overlap,
      distribution: options.distribution,
      maxOnScreen: options.limits.view ?? Number.POSITIVE_INFINITY,
      seed: options.seed,
    });
    return this._layout;
  }

  private _toLayoutItem(
    item: TimelineItem<T>,
    index: number,
    rate: number,
    fixedSec: number,
  ): LayoutItem {
    const kind = item.kind ?? 'scroll';
    if (kind === 'scroll') {
      const direction = item.direction ?? this.options.direction;
      return {
        index,
        time: item.time,
        width: item.width,
        kind: direction === 'left' ? 'ltr' : 'rtl',
      };
    }
    let end = item.time + fixedSec;
    if (item.end !== undefined) {
      end = item.end;
    } else if (item.duration !== undefined) {
      end = item.time + item.duration / rate / 1000;
    }
    return {
      index,
      time: item.time,
      width: item.width,
      kind,
      end,
      always: item.always,
    };
  }

  private _tick = () => {
    this._frame = this.frames.request(this._tick);
    this._update();
  };

  private _update() {
    const clock = this._clock;
    if (!clock || !this.container.parentNode || this._rows.length === 0) {
      return;
    }
    const wall = this.frames.now();
    const clockTime = clock.time() - this._offset;
    const rate = clock.rate();
    if (clockTime !== this._lastClockTime) {
      this._lastClockTime = clockTime;
      this._lastClockMove = wall;
    }
    const stalled = wall - this._lastClockMove >= STALL_MS;
    const playing = clock.playing() && rate > 0 && !stalled;

    const shown = this._shown;
    const expected = shown.playing
      ? shown.time + ((wall - this._shownWall) / 1000) * shown.rate
      : shown.time;
    const resync =
      this._dirty ||
      playing !== shown.playing ||
      rate !== shown.rate ||
      (!playing && clockTime !== shown.time) ||
      !(Math.abs(clockTime - expected) <= DRIFT_SEC);

    if (resync) {
      this._shown = { time: clockTime, playing, rate };
      this._shownWall = wall;
      this._dirty = false;
      this._reconcile(this._shown, true);
    } else {
      this._reconcile({ time: expected, playing, rate }, false);
    }
  }

  private _reconcile(state: TimelineState, resync: boolean) {
    const visible = visibleAt(this._ensureLayout(), state.time);
    const keep = new Set<number>();
    for (const placement of visible) {
      keep.add(placement.index);
    }
    for (const [index, dm] of Array.from(this._live)) {
      if (!keep.has(index)) {
        this._live.delete(index);
        dm.destroy();
      }
    }
    for (const placement of visible) {
      const existing = this._live.get(placement.index);
      if (existing) {
        if (resync) existing._sync(state);
      } else if (!this._prevented.has(placement.index)) {
        this._create(placement, state);
      }
    }
  }

  private _create(placement: Placement, state: TimelineState) {
    const item = this._items[placement.index];
    const rows = this._rows;
    const trackIndex =
      placement.kind === 'bottom'
        ? rows.length - 1 - placement.lane
        : placement.lane;
    const row = rows[trackIndex];
    if (!row) return;
    const scrolling = placement.kind === 'rtl' || placement.kind === 'ltr';
    const dm = new TimelineDanmaku<T>({
      data: item.data,
      kind: scrolling ? 'scroll' : (placement.kind as 'top' | 'bottom'),
      start: placement.start,
      end: placement.end,
      styles: this._styles,
      hidden: this._hidden,
      managerLifecycle: this.pluginSystem.lifecycle,
    });
    if (item.plugin) dm.use(item.plugin);

    const { prevent } = this.pluginSystem.lifecycle.willRender.emit({
      prevent: false,
      danmaku: dm,
      trackIndex,
    });
    if (prevent === true) {
      this._prevented.add(placement.index);
      return;
    }

    this._live.set(placement.index, dm);
    dm._createNode();
    const { width } = this.container;
    if (scrolling) {
      const rtl = placement.kind === 'rtl';
      dm._scroll(
        row.middle,
        rtl ? width : -placement.width,
        rtl ? -placement.width : width,
        state,
      );
    } else {
      dm._fix({ x: width / 2, y: row.middle });
    }
    dm._appendNode(this.container.node);
  }
}
