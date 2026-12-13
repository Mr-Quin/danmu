import {
  type LayoutItem,
  type LayoutOptions,
  layoutTimeline,
} from '../timeline/layout';
import { visibleAt } from '../timeline/visibleAt';

const OPTIONS: LayoutOptions = {
  stageWidth: 1000,
  laneCount: 8,
  fixedLaneCount: 4,
  runSec: 10,
  fixedSec: 5,
  gap: 10,
  overlap: 0,
  distribution: 'random',
  maxOnScreen: 500,
  seed: 1,
};

function items(): LayoutItem[] {
  const list: LayoutItem[] = [];
  for (let index = 0; index < 600; index++) {
    const time = index * 0.25;
    let kind: LayoutItem['kind'] = 'rtl';
    if (index % 13 === 0) {
      kind = 'top';
    } else if (index % 17 === 0) {
      kind = 'bottom';
    }
    list.push({ index, time, kind, width: 60 + ((index * 37) % 300) });
  }
  list.push({
    index: 600,
    time: 20,
    kind: 'top',
    width: 120,
    end: 60,
    always: true,
  });
  return list;
}

function snapshot(layout: ReturnType<typeof layoutTimeline>, t: number) {
  return visibleAt(layout, t)
    .map((placement) => `${placement.index}@${placement.lane}`)
    .toSorted();
}

describe('visibleAt', () => {
  const layout = layoutTimeline(items(), OPTIONS);

  it('returns exactly the placements whose run covers the time', () => {
    for (const t of [-1, 0, 4.9, 10, 37.3, 59.99, 200]) {
      const expected = [...layout.scroll, ...layout.fixed]
        .filter((placement) => placement.start <= t && t < placement.end)
        .map((placement) => `${placement.index}@${placement.lane}`)
        .toSorted();
      expect(snapshot(layout, t)).toEqual(expected);
    }
  });

  it('finds a long-lived fixed comment long after it started', () => {
    expect(visibleAt(layout, 55).map((placement) => placement.index)).toContain(
      600,
    );
  });

  it('gives the same picture however the time is reached', () => {
    const times = Array.from({ length: 300 }, (_, i) => i * 0.5);
    const forward = times.map((t) => snapshot(layout, t));
    const backward = times
      .toReversed()
      .map((t) => snapshot(layout, t))
      .toReversed();
    const order = times.map((_, i) => (i * 97) % times.length);
    const jumped: string[][] = [];
    for (const i of order) {
      jumped[i] = snapshot(layout, times[i]);
    }
    expect(backward).toEqual(forward);
    expect(jumped).toEqual(forward);
  });
});
