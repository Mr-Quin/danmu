import type { Placement, TimelineLayout } from './layout';

/** First index in `placements` whose `key` is greater than `value`. */
function firstAfter(
  placements: readonly Placement[],
  value: number,
  key: (placement: Placement) => number,
) {
  let lo = 0;
  let hi = placements.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key(placements[mid]) > value) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

/** The placements on screen at media time `t`: `start <= t < end`. */
export function visibleAt(layout: TimelineLayout, t: number): Placement[] {
  const visible: Placement[] = [];

  const { scroll } = layout;
  for (
    let i = firstAfter(scroll, t, (placement) => placement.end);
    i < scroll.length && scroll[i].start <= t;
    i++
  ) {
    visible.push(scroll[i]);
  }

  const { fixed } = layout;
  for (
    let i = firstAfter(
      fixed,
      t - layout.maxFixedSec,
      (placement) => placement.start,
    );
    i < fixed.length && fixed[i].start <= t;
    i++
  ) {
    if (fixed[i].end > t) {
      visible.push(fixed[i]);
    }
  }

  return visible;
}
