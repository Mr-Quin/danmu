import { Container } from '../container';
import type { AreaOptions } from '../types';
import {
  layoutTimeline,
  scrollX,
  type FixedKind,
  type LayoutOptions,
  type Placement,
  type ScrollKind,
  type TimelineLayout,
} from './layout';
import { visibleAt } from './visibleAt';

export interface TimelineComment<T> {
  data: T;
  /** Media seconds at which the comment appears. */
  time: number;
  kind: ScrollKind | FixedKind;
  /** Width in px the layout reserves; it should match the rendered width. */
  width: number;
  /** Media seconds at which a fixed comment goes. */
  end?: number;
  /** A fixed comment that shows even when every slot is taken. */
  always?: boolean;
}

/** Media time the timeline follows, read once per animation frame. */
export interface TimelineClock {
  time(): number;
  playing(): boolean;
  rate(): number;
}

export interface FrameScheduler {
  request(callback: () => void): number;
  cancel(id: number): void;
  /** Milliseconds, on the same clock as the frames. */
  now(): number;
}

export interface TimelineOptions<T> {
  trackHeight: number;
  /** At most this many scrolling lanes; 0 or less for as many as fit. */
  trackLimit?: number;
  gap: number;
  overlap: number;
  distribution: 'random' | 'order';
  maxOnScreen: number;
  runSec: number;
  fixedSec: number;
  seed?: number;
  /** Fills the node of a comment as it comes on screen. */
  render(node: HTMLElement, comment: TimelineComment<T>): void;
  /** Called as a comment's node leaves the screen. */
  release?(node: HTMLElement, comment: TimelineComment<T>): void;
  scheduler?: FrameScheduler;
}

type LayoutKeys =
  | 'trackHeight'
  | 'trackLimit'
  | 'gap'
  | 'overlap'
  | 'distribution'
  | 'maxOnScreen'
  | 'runSec'
  | 'fixedSec'
  | 'seed';

/**
 * Media time the clock may drift from where steady playback would have it
 * before the animated danmaku are placed again.
 */
const DRIFT_SEC = 0.15;
/** A playing clock whose time stands still this long is treated as stalled. */
const STALL_MS = 100;

const browserScheduler: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (id) => cancelAnimationFrame(id),
  now: () => performance.now(),
};

/**
 * Draws danmaku from a media clock: what is on screen depends only on the
 * clock's time minus the offset, so playing, seeking, scrubbing the seek bar
 * and changing the offset all show the same danmaku in the same places for
 * the same time. While the clock plays steadily the browser animates the
 * scrolling danmaku; otherwise they are placed every frame.
 */
export class Timeline<T> {
  public container = new Container();
  private options: TimelineOptions<T>;
  private scheduler: FrameScheduler;
  private comments: TimelineComment<T>[] = [];
  private layout: TimelineLayout | null = null;
  private nodes = new Map<number, HTMLElement>();
  private clock: TimelineClock | null = null;
  private offsetSec = 0;
  private frame: number | null = null;
  private dirty = true;
  private animating = false;
  private syncTime = 0;
  private syncWall = 0;
  private syncRate = 1;
  private lastTime = Number.NaN;
  private lastMoveWall = 0;

  public constructor(options: TimelineOptions<T>) {
    this.options = options;
    this.scheduler = options.scheduler ?? browserScheduler;
    this.container.setStyle('pointerEvents', 'none');
  }

  public mount(parent: HTMLElement) {
    this.container._mount(parent);
    this.relayout();
    this.start();
  }

  public unmount() {
    this.stop();
    this.clearNodes();
    this.container._unmount();
  }

  public destroy() {
    this.unmount();
    this.comments = [];
    this.layout = null;
    this.clock = null;
  }

  public setClock(clock: TimelineClock) {
    this.clock = clock;
    this.dirty = true;
    this.start();
  }

  public setComments(comments: TimelineComment<T>[]) {
    this.clearNodes();
    this.comments = comments;
    this.relayout();
  }

  /** Seconds the danmaku play late; negative plays them early. */
  public setOffset(offsetSec: number) {
    this.offsetSec = offsetSec;
    this.dirty = true;
  }

  public updateOptions(options: Partial<Pick<TimelineOptions<T>, LayoutKeys>>) {
    this.options = { ...this.options, ...options };
    this.relayout();
  }

  public setArea(area: AreaOptions) {
    this.container._updateSize(area);
    this.resize();
  }

  /** Measures the stage again and lays the danmaku out for its new size. */
  public resize() {
    this.container._format();
    this.relayout();
  }

  /** Comments laid out, dropped for want of room, and on screen now. */
  public stats() {
    return {
      total: this.comments.length,
      dropped: this.layout ? this.layout.dropped.length : 0,
      onScreen: this.nodes.size,
    };
  }

  public show() {
    this.container.setStyle('visibility', 'visible');
  }

  public hide() {
    this.container.setStyle('visibility', 'hidden');
  }

  private relayout() {
    const { width, height } = this.container;
    const { trackHeight, trackLimit = 0 } = this.options;
    let laneCount = trackHeight > 0 ? Math.floor(height / trackHeight) : 0;
    if (trackLimit > 0) {
      laneCount = Math.min(laneCount, trackLimit);
    }
    const options: LayoutOptions = {
      stageWidth: width,
      laneCount,
      fixedLaneCount: laneCount,
      runSec: this.options.runSec,
      fixedSec: this.options.fixedSec,
      gap: this.options.gap,
      overlap: this.options.overlap,
      distribution: this.options.distribution,
      maxOnScreen: this.options.maxOnScreen,
      seed: this.options.seed ?? 1,
    };
    this.layout = layoutTimeline(
      this.comments.map((comment, index) => ({
        index,
        time: comment.time,
        kind: comment.kind,
        width: comment.width,
        end: comment.end,
        always: comment.always,
      })),
      options,
    );
    // Lanes may have changed under nodes that stay on screen.
    this.clearNodes();
    this.dirty = true;
  }

  private start() {
    if (this.frame !== null || !this.clock || !this.container.parentNode) {
      return;
    }
    this.frame = this.scheduler.request(this.tick);
  }

  private stop() {
    if (this.frame !== null) {
      this.scheduler.cancel(this.frame);
      this.frame = null;
    }
  }

  private tick = () => {
    this.frame = this.scheduler.request(this.tick);
    const clock = this.clock;
    if (!clock || !this.layout) {
      return;
    }
    const wall = this.scheduler.now();
    const time = clock.time() - this.offsetSec;
    const rate = clock.rate();
    if (time !== this.lastTime) {
      this.lastMoveWall = wall;
    }
    const moved = time !== this.lastTime;
    this.lastTime = time;

    const stalled = wall - this.lastMoveWall >= STALL_MS;
    const steady = clock.playing() && rate > 0 && !stalled;
    if (!steady) {
      if (this.dirty || moved || this.animating) {
        this.place(time, false, rate);
      }
      return;
    }

    const expected = this.syncTime + ((wall - this.syncWall) / 1000) * rate;
    if (
      this.dirty ||
      !this.animating ||
      rate !== this.syncRate ||
      Math.abs(time - expected) > DRIFT_SEC
    ) {
      this.place(time, true, rate);
      this.syncTime = time;
      this.syncWall = wall;
      this.syncRate = rate;
      return;
    }
    this.admit(time, rate);
  };

  /** Puts every danmaku on screen at `time` where its run has it. */
  private place(time: number, animate: boolean, rate: number) {
    const visible = this.sync(time);
    this.position(visible, time, animate, rate);
    this.animating = animate;
    this.dirty = false;
  }

  /** During steady playback, starts the danmaku whose time has come. */
  private admit(time: number, rate: number) {
    const before = new Set(this.nodes.keys());
    const visible = this.sync(time);
    const arrived = visible.filter((placement) => !before.has(placement.index));
    if (arrived.length > 0) {
      this.position(arrived, time, true, rate);
    }
  }

  /** Creates and removes nodes so they match what is on screen at `time`. */
  private sync(time: number) {
    const visible = this.layout ? visibleAt(this.layout, time) : [];
    const keep = new Set(visible.map((placement) => placement.index));
    for (const [index, node] of this.nodes) {
      if (!keep.has(index)) {
        this.removeNode(index, node);
      }
    }
    for (const placement of visible) {
      if (!this.nodes.has(placement.index)) {
        this.createNode(placement);
      }
    }
    return visible;
  }

  private position(
    placements: Placement[],
    time: number,
    animate: boolean,
    rate: number,
  ) {
    const width = this.container.width;
    const moving: Placement[] = [];
    for (const placement of placements) {
      const node = this.nodes.get(placement.index);
      if (!node || placement.kind === 'top' || placement.kind === 'bottom') {
        continue;
      }
      node.style.transition = 'none';
      node.style.transform = `translateX(${scrollX(placement, time, width)}px)`;
      moving.push(placement);
    }
    if (!animate || moving.length === 0) {
      return;
    }
    // Commit the start positions so the transitions run from them.
    void this.container.node.offsetWidth;
    for (const placement of moving) {
      const node = this.nodes.get(placement.index)!;
      const ms = Math.max(((placement.end - time) / rate) * 1000, 0);
      const exit = placement.kind === 'ltr' ? width : -placement.width;
      node.style.transition = `transform ${Math.round(ms)}ms linear`;
      node.style.transform = `translateX(${exit}px)`;
    }
  }

  private createNode(placement: Placement) {
    const comment = this.comments[placement.index];
    const { trackHeight } = this.options;
    const node = document.createElement('div');
    node.setAttribute('data-danmu-timeline', '');
    node.style.position = 'absolute';
    node.style.whiteSpace = 'pre';
    node.style.display = 'flex';
    node.style.alignItems = 'center';
    node.style.height = `${trackHeight}px`;
    node.style.lineHeight = `${trackHeight}px`;
    if (placement.kind === 'top' || placement.kind === 'bottom') {
      const row =
        placement.kind === 'top'
          ? placement.lane
          : Math.floor(this.container.height / trackHeight) -
            1 -
            placement.lane;
      node.style.top = `${row * trackHeight}px`;
      node.style.left = '50%';
      node.style.transform = 'translateX(-50%)';
    } else {
      node.style.top = `${placement.lane * trackHeight}px`;
      node.style.left = '0';
      node.style.willChange = 'transform';
    }
    this.options.render(node, comment);
    this.container.node.appendChild(node);
    this.nodes.set(placement.index, node);
  }

  private removeNode(index: number, node: HTMLElement) {
    this.nodes.delete(index);
    node.remove();
    this.options.release?.(node, this.comments[index]);
  }

  private clearNodes() {
    for (const [index, node] of this.nodes) {
      this.removeNode(index, node);
    }
    this.animating = false;
  }
}

export function createTimeline<T>(options: TimelineOptions<T>) {
  return new Timeline<T>(options);
}
