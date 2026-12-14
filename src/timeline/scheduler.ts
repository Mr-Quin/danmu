import type { Engine } from '../engine';
import type { FacileDanmaku, TimelineState } from '../danmaku/facile';
import type { FlexibleDanmaku } from '../danmaku/flexible';
import type {
  Danmaku,
  DanmakuType,
  Direction,
  DanmakuPlugin,
  ManagerOptions,
  RenderOptions,
} from '../types';
import {
  layoutTimeline,
  type LayoutItem,
  type Placement,
  type TimelineLayout,
} from './layout';
import { visibleAt } from './visibleAt';

export interface TimelineItem<T> {
  data: T;
  /** Media seconds at which the danmaku appears. */
  time: number;
  /** Width in px the layout reserves; it should match the rendered width. */
  width: number;
  /** @default 'scroll' */
  type?: 'scroll' | 'top' | 'bottom';
  /** Direction of a scrolling danmaku, as in `push`. */
  direction?: Exclude<Direction, 'none'>;
  /**
   * How long a top or bottom danmaku stays, in ms before `rate` applies, as
   * in `pushFlexibleDanmaku`. Defaults to the middle of `durationRange`.
   */
  duration?: number;
  /** Media seconds at which a top or bottom danmaku goes; wins over `duration`. */
  end?: number;
  /** A top or bottom danmaku that shows even when every row is taken. */
  always?: boolean;
  plugin?: DanmakuPlugin<T>;
}

/** The media time the timeline follows, read once per animation frame. */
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

export interface TimelineStats {
  total: number;
  dropped: number;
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

function directionOf(placement: Placement): Direction {
  if (placement.kind === 'ltr') return 'left';
  if (placement.kind === 'rtl') return 'right';
  return 'none';
}

const browserFrames: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (id) => cancelAnimationFrame(id),
  now: () => performance.now(),
};

/**
 * Shows danmaku by media time: which danmaku are on screen and where depends
 * only on the clock's time minus the offset. During steady playback the
 * danmaku's Web Animations move them on the compositor; whenever the clock
 * pauses, stalls, jumps or changes rate, or the offset moves, every danmaku
 * is placed at the clock's time again.
 */
export class TimelineScheduler<T> {
  private items: TimelineItem<T>[] = [];
  private layout: TimelineLayout | null = null;
  private live = new Map<number, Danmaku<T>>();
  private prevented = new Set<number>();
  private clock: TimelineClock | null = null;
  private offset = 0;
  private frame: number | null = null;
  private dirty = true;
  private shown: TimelineState = { time: Number.NaN, playing: false, rate: 1 };
  private shownWall = 0;
  private lastClockTime = Number.NaN;
  private lastClockMove = 0;

  public constructor(
    private engine: Engine<T>,
    private getOptions: () => ManagerOptions,
    private getRenderOptions: () => RenderOptions<T>,
    private isFrozen: () => boolean,
    public frames: FrameScheduler = browserFrames,
  ) {}

  public get active() {
    return this.clock !== null;
  }

  public setItems(items: TimelineItem<T>[]) {
    this.items = items;
    this.relayout();
  }

  public setClock(clock: TimelineClock | null) {
    this.clock = clock;
    this.dirty = true;
    if (clock) {
      this.start();
    } else {
      this.stop();
      this.removeAll();
    }
  }

  /** Seconds the danmaku show late; negative shows them early. */
  public setOffset(seconds: number) {
    this.offset = seconds;
    this.dirty = true;
  }

  public stats(): TimelineStats {
    return {
      total: this.items.length,
      dropped: this.layout ? this.layout.dropped.length : 0,
    };
  }

  /** Lays everything out again, for new items, options or stage size. */
  public relayout() {
    this.removeAll();
    this.prevented.clear();
    this.layout = null;
    this.dirty = true;
  }

  /** Forgets its danmaku of `type`, or all, after `clear()` destroyed them. */
  public forget(type?: DanmakuType | null) {
    for (const [index, dm] of Array.from(this.live)) {
      if (!type || dm.type === type) {
        this.live.delete(index);
      }
    }
    this.dirty = true;
  }

  public stop() {
    if (this.frame !== null) {
      this.frames.cancel(this.frame);
      this.frame = null;
    }
  }

  private start() {
    if (this.frame === null) {
      this.frame = this.frames.request(this.tick);
    }
  }

  private removeAll() {
    const all = Array.from(this.live.values());
    this.live.clear();
    for (const dm of all) {
      dm.destroy();
    }
  }

  private ensureLayout() {
    if (this.layout) return this.layout;
    const options = this.getOptions();
    const { container, rows } = this.engine;
    const rate = options.rate > 0 ? options.rate : 1;
    const [min, max] = options.durationRange;
    const runMs = (min + max) / 2 / rate;
    const gap = container._toNumber('width', options.gap);
    const items: LayoutItem[] = this.items.map((item, index) =>
      this.toLayoutItem(item, index, rate, runMs),
    );
    this.layout = layoutTimeline(items, {
      stageWidth: container.width,
      laneCount: rows,
      fixedLaneCount: rows,
      runSec: runMs / 1000,
      fixedSec: runMs / 1000,
      gap,
      overlap: options.overlap ?? 0,
      distribution: options.distribution ?? 'random',
      maxOnScreen: options.limits.view ?? Number.POSITIVE_INFINITY,
      seed: 1,
    });
    return this.layout;
  }

  private toLayoutItem(
    item: TimelineItem<T>,
    index: number,
    rate: number,
    runMs: number,
  ): LayoutItem {
    const type = item.type ?? 'scroll';
    if (type === 'scroll') {
      const direction = item.direction ?? this.getOptions().direction;
      return {
        index,
        time: item.time,
        width: item.width,
        kind: direction === 'left' ? 'ltr' : 'rtl',
      };
    }
    const end =
      item.end ??
      item.time +
        (item.duration !== undefined ? item.duration / rate : runMs) / 1000;
    return {
      index,
      time: item.time,
      width: item.width,
      kind: type,
      end,
      always: item.always,
    };
  }

  private tick = () => {
    this.frame = this.frames.request(this.tick);
    const clock = this.clock;
    if (!clock || !this.engine.container.parentNode || this.engine.rows === 0) {
      return;
    }
    const wall = this.frames.now();
    const clockTime = clock.time() - this.offset;
    const rate = clock.rate();
    if (clockTime !== this.lastClockTime) {
      this.lastClockTime = clockTime;
      this.lastClockMove = wall;
    }
    const stalled = wall - this.lastClockMove >= STALL_MS;
    const playing = clock.playing() && rate > 0 && !stalled && !this.isFrozen();

    const expected = this.shown.playing
      ? this.shown.time + ((wall - this.shownWall) / 1000) * this.shown.rate
      : this.shown.time;
    const resync =
      this.dirty ||
      playing !== this.shown.playing ||
      rate !== this.shown.rate ||
      (!playing && clockTime !== this.shown.time) ||
      !(Math.abs(clockTime - expected) <= DRIFT_SEC);

    if (resync) {
      this.shown = { time: clockTime, playing, rate };
      this.shownWall = wall;
      this.dirty = false;
    }
    const state = resync ? this.shown : { time: expected, playing, rate };
    this.reconcile(state, resync);
  };

  private reconcile(state: TimelineState, resync: boolean) {
    const layout = this.ensureLayout();
    const visible = visibleAt(layout, state.time);
    const keep = new Set<number>();
    for (const placement of visible) {
      keep.add(placement.index);
    }
    for (const [index, dm] of Array.from(this.live)) {
      if (!keep.has(index)) {
        this.live.delete(index);
        dm.destroy();
      }
    }

    let rendered = false;
    for (const placement of visible) {
      const existing = this.live.get(placement.index);
      if (existing) {
        if (resync && existing.type === 'facile') {
          existing._syncTimeline(state);
        }
        continue;
      }
      if (this.prevented.has(placement.index)) continue;
      if (!rendered) {
        this.getRenderOptions().hooks.render.call(null, 'facile');
        rendered = true;
      }
      this.create(placement, state);
    }
  }

  private create(placement: Placement, state: TimelineState) {
    const item = this.items[placement.index];
    const scrolling = placement.kind === 'rtl' || placement.kind === 'ltr';
    const rows = this.engine.rows;
    const trackIndex =
      placement.kind === 'bottom' ? rows - 1 - placement.lane : placement.lane;
    const dm = this.engine.renderTimelineDanmaku(
      scrolling ? 'facile' : 'flexible',
      item.data,
      {
        rate: 1,
        speed: null,
        progress: 0,
        plugin: item.plugin as DanmakuPlugin<T>,
        duration: (placement.end - placement.start) * 1000,
        direction: directionOf(placement),
      },
      trackIndex,
      this.getRenderOptions(),
    );
    if (!dm) {
      this.prevented.add(placement.index);
      return;
    }
    this.live.set(placement.index, dm);
    const { width } = this.engine.container;
    const track = this.engine.tracks[trackIndex];
    if (scrolling) {
      const rtl = placement.kind === 'rtl';
      (dm as FacileDanmaku<T>)._setOffOnTimeline(
        {
          start: placement.start,
          end: placement.end,
          from: rtl ? width : -placement.width,
          to: rtl ? -placement.width : width,
        },
        state,
      );
    } else {
      (dm as FlexibleDanmaku<T>)._showOnTimeline(placement, {
        x: width / 2,
        y: track.location.middle,
      });
    }
  }
}
