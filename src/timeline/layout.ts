export type ScrollKind = 'rtl' | 'ltr';
export type FixedKind = 'top' | 'bottom';

export interface LayoutItem {
  /** Identifies the comment, usually its index in the sorted comment list. */
  index: number;
  /** Media seconds at which the comment appears. */
  time: number;
  kind: ScrollKind | FixedKind;
  /** Rendered width in px. */
  width: number;
  /** Media seconds at which a fixed comment goes; defaults to `time + fixedSec`. */
  end?: number;
  /** A fixed comment that shows even when every slot is taken. */
  always?: boolean;
}

export interface LayoutOptions {
  stageWidth: number;
  laneCount: number;
  fixedLaneCount: number;
  /** Media seconds a scrolling comment takes to cross the stage. */
  runSec: number;
  fixedSec: number;
  /** Least space in px between two comments in a lane. */
  gap: number;
  /** Share of a comment's width the next one in its lane may cover, 0 to 1. */
  overlap: number;
  distribution: 'random' | 'order';
  maxOnScreen: number;
  seed: number;
}

export interface Placement {
  index: number;
  kind: ScrollKind | FixedKind;
  lane: number;
  start: number;
  end: number;
  width: number;
}

export interface TimelineLayout {
  /** Scrolling placements in time order; their ends are in order too. */
  scroll: Placement[];
  /** Fixed placements in time order. */
  fixed: Placement[];
  dropped: number[];
  runSec: number;
  /** The longest time a fixed placement stays up. */
  maxFixedSec: number;
}

/**
 * Left edge in px of a scrolling placement at media time `t`. It enters with
 * its leading edge on the stage edge and leaves when its trailing edge has
 * crossed the other edge.
 */
export function scrollX(placement: Placement, t: number, stageWidth: number) {
  const progress = (t - placement.start) / (placement.end - placement.start);
  const travelled = (stageWidth + placement.width) * progress;
  if (placement.kind === 'ltr') {
    return travelled - placement.width;
  }
  return stageWidth - travelled;
}

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Lane indices in the order a comment tries them. */
function laneOrder(options: LayoutOptions) {
  const lanes = Array.from({ length: options.laneCount }, (_, i) => i);
  if (options.distribution === 'order') {
    return () => lanes;
  }
  const shuffled = [...lanes];
  return (index: number) => {
    const random = mulberry32(options.seed * 0x9e3779b1 + index);
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const swap = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = swap;
    }
    return shuffled;
  };
}

function fitsBehind(
  ahead: Placement,
  item: LayoutItem,
  options: LayoutOptions,
): boolean {
  if (ahead.kind !== item.kind) {
    return item.time >= ahead.end;
  }
  const { stageWidth, runSec, gap, overlap } = options;
  const aheadSpeed = (stageWidth + ahead.width) / runSec;
  const entered = aheadSpeed * (item.time - ahead.start);
  if (entered - ahead.width < gap) {
    return false;
  }
  // Both move at constant speed, so the space between them is smallest at
  // one end of their time together: the moment the new one enters, or the
  // moment the one ahead leaves. The space kept includes a margin of the new
  // comment's width, which overlap shrinks: at 1 the two may touch but never
  // cover each other.
  const speed = (stageWidth + item.width) / runSec;
  const travelledWhenAheadLeaves = speed * (ahead.end - item.time);
  const margin = item.width * (1 - overlap);
  return stageWidth - travelledWhenAheadLeaves >= gap + margin;
}

/**
 * Gives each comment a lane and its time on screen, in time order, so the
 * picture at a media time depends only on the comments and these options.
 * A comment that finds no room is dropped rather than delayed.
 */
export function layoutTimeline(
  items: readonly LayoutItem[],
  options: LayoutOptions,
): TimelineLayout {
  const sorted = items.toSorted((a, b) => a.time - b.time || a.index - b.index);
  const lanes = laneOrder(options);
  const laneLast: (Placement | undefined)[] = Array.from({
    length: options.laneCount,
  });
  const slots: Record<FixedKind, (Placement | undefined)[]> = {
    top: Array.from({ length: options.fixedLaneCount }),
    bottom: Array.from({ length: options.fixedLaneCount }),
  };
  const scroll: Placement[] = [];
  const fixed: Placement[] = [];
  const dropped: number[] = [];
  const onScreen = new MinHeap();
  let maxFixedSec = 0;

  for (const item of sorted) {
    while (onScreen.size > 0 && onScreen.peek() <= item.time) {
      onScreen.pop();
    }
    if (onScreen.size >= options.maxOnScreen && !item.always) {
      dropped.push(item.index);
      continue;
    }
    if (item.kind === 'top' || item.kind === 'bottom') {
      const end = item.end ?? item.time + options.fixedSec;
      const lane = pickSlot(slots[item.kind], item);
      if (lane === undefined) {
        dropped.push(item.index);
        continue;
      }
      const placement: Placement = {
        index: item.index,
        kind: item.kind,
        lane,
        start: item.time,
        end,
        width: item.width,
      };
      slots[item.kind][lane] = placement;
      fixed.push(placement);
      onScreen.push(end);
      maxFixedSec = Math.max(maxFixedSec, end - item.time);
      continue;
    }

    const order = lanes(item.index);
    const fitsIn = (opts: LayoutOptions) => (candidate: number) => {
      const ahead = laneLast[candidate];
      return !ahead || fitsBehind(ahead, item, opts);
    };
    // Overlap is for a crowded screen: a lane where the comment fits whole
    // always wins over one where it would cover the comment ahead.
    let lane = order.find(fitsIn({ ...options, overlap: 0 }));
    if (lane === undefined && options.overlap > 0) {
      lane = order.find(fitsIn(options));
    }
    if (lane === undefined) {
      dropped.push(item.index);
      continue;
    }
    const placement: Placement = {
      index: item.index,
      kind: item.kind,
      lane,
      start: item.time,
      end: item.time + options.runSec,
      width: item.width,
    };
    laneLast[lane] = placement;
    scroll.push(placement);
    onScreen.push(placement.end);
  }

  return { scroll, fixed, dropped, runSec: options.runSec, maxFixedSec };
}

function pickSlot(
  slots: (Placement | undefined)[],
  item: LayoutItem,
): number | undefined {
  const free = slots.findIndex((slot) => !slot || slot.end <= item.time);
  if (free !== -1) {
    return free;
  }
  if (!item.always || slots.length === 0) {
    return undefined;
  }
  let soonest = 0;
  for (let i = 1; i < slots.length; i++) {
    if ((slots[i]?.end ?? 0) < (slots[soonest]?.end ?? 0)) {
      soonest = i;
    }
  }
  return soonest;
}

class MinHeap {
  private items: number[] = [];

  public get size() {
    return this.items.length;
  }

  public peek() {
    return this.items[0];
  }

  public push(value: number) {
    const items = this.items;
    items.push(value);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent] <= items[i]) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }

  public pop() {
    const items = this.items;
    const last = items.pop();
    if (items.length === 0 || last === undefined) return;
    items[0] = last;
    let i = 0;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let smallest = i;
      if (left < items.length && items[left] < items[smallest]) smallest = left;
      if (right < items.length && items[right] < items[smallest])
        smallest = right;
      if (smallest === i) break;
      [items[smallest], items[i]] = [items[i], items[smallest]];
      i = smallest;
    }
  }
}
