import {
  type LayoutItem,
  type LayoutOptions,
  layoutTimeline,
  type Placement,
  scrollX,
} from '../timeline/layout';

const OPTIONS: LayoutOptions = {
  stageWidth: 1000,
  laneCount: 3,
  fixedLaneCount: 2,
  runSec: 10,
  fixedSec: 5,
  gap: 10,
  overlap: 0,
  distribution: 'order',
  maxOnScreen: 500,
  seed: 1,
};

function scroll(index: number, time: number, width = 100): LayoutItem {
  return { index, time, kind: 'rtl', width };
}

function lanesOf(placements: Placement[]) {
  return placements.map((placement) => placement.lane);
}

function randomItems(count: number, seed: number): LayoutItem[] {
  let state = seed;
  const next = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  const items: LayoutItem[] = [];
  let time = 0;
  for (let index = 0; index < count; index++) {
    time += next() * 0.4;
    const roll = next();
    let kind: LayoutItem['kind'] = 'rtl';
    if (roll > 0.95) {
      kind = 'top';
    } else if (roll > 0.9) {
      kind = 'bottom';
    } else if (roll > 0.85) {
      kind = 'ltr';
    }
    items.push({ index, time, kind, width: 40 + next() * 400 });
  }
  return items;
}

describe('layoutTimeline', () => {
  it('runs a scrolling comment for the run time from its own time', () => {
    const layout = layoutTimeline([scroll(0, 3)], OPTIONS);
    expect(layout.scroll).toEqual([
      { index: 0, kind: 'rtl', lane: 0, start: 3, end: 13, width: 100 },
    ]);
  });

  it('puts a comment in the first lane whose last comment has cleared the entry edge', () => {
    // At 1000 + 100 px per 10 s, a 100 px comment clears 110 px after 1 s.
    const layout = layoutTimeline(
      [scroll(0, 0), scroll(1, 0.5), scroll(2, 1.05)],
      { ...OPTIONS, laneCount: 2, overlap: 1 },
    );
    expect(lanesOf(layout.scroll)).toEqual([0, 1, 0]);
  });

  it('keeps a faster comment from catching the slower one ahead of it', () => {
    // The wide comment is faster and would catch the short one before it leaves.
    const layout = layoutTimeline(
      [scroll(0, 0, 50), scroll(1, 1, 900)],
      OPTIONS,
    );
    expect(lanesOf(layout.scroll)).toEqual([0, 1]);
  });

  it('counts fixed comments against maxOnScreen too', () => {
    const items: LayoutItem[] = [
      { index: 0, time: 0, width: 100, kind: 'top' },
      { index: 1, time: 0.1, width: 100, kind: 'rtl' },
      { index: 2, time: 0.2, width: 100, kind: 'bottom', always: true },
    ];
    const layout = layoutTimeline(items, { ...OPTIONS, maxOnScreen: 1 });
    expect(layout.dropped).toEqual([1]);
    expect(layout.fixed.map((p) => p.index)).toEqual([0, 2]);
  });

  it('drops a comment that finds no lane, without delaying it', () => {
    const layout = layoutTimeline(
      [scroll(0, 0), scroll(1, 0), scroll(2, 0), scroll(3, 0)],
      OPTIONS,
    );
    expect(layout.scroll.map((placement) => placement.index)).toEqual([
      0, 1, 2,
    ]);
    expect(layout.dropped).toEqual([3]);
  });

  it('drops a comment that would put more than maxOnScreen comments up', () => {
    const layout = layoutTimeline(
      [scroll(0, 0), scroll(1, 0.1), scroll(2, 0.2)],
      { ...OPTIONS, maxOnScreen: 2 },
    );
    expect(layout.dropped).toEqual([2]);
  });

  it('lets overlap allow a faster comment to catch up with the one ahead', () => {
    // Without overlap the one behind also keeps its own width clear.
    const items = [scroll(0, 0), scroll(1, 1.05)];
    const oneLane = { ...OPTIONS, laneCount: 1 };
    expect(layoutTimeline(items, oneLane).dropped).toEqual([1]);
    expect(
      lanesOf(layoutTimeline(items, { ...oneLane, overlap: 1 }).scroll),
    ).toEqual([0, 0]);
  });

  it('never lets a comment enter on top of the one ahead, whatever the overlap', () => {
    const items = [scroll(0, 0), scroll(1, 0.5)];
    const layout = layoutTimeline(items, {
      ...OPTIONS,
      laneCount: 1,
      overlap: 1,
      gap: 0,
    });

    expect(lanesOf(layout.scroll)).toEqual([0]);
    expect(layout.dropped).toEqual([1]);
  });

  it('keeps opposite directions apart until the lane is empty', () => {
    const layout = layoutTimeline(
      [scroll(0, 0), { index: 1, time: 5, kind: 'ltr', width: 100 }],
      { ...OPTIONS, laneCount: 1 },
    );
    expect(layout.dropped).toEqual([1]);
  });

  it('stacks fixed comments into free slots from their own edge', () => {
    const layout = layoutTimeline(
      [
        { index: 0, time: 0, kind: 'top', width: 100 },
        { index: 1, time: 1, kind: 'top', width: 100 },
        { index: 2, time: 2, kind: 'bottom', width: 100 },
        { index: 3, time: 3, kind: 'top', width: 100 },
        { index: 4, time: 5.5, kind: 'top', width: 100 },
      ],
      OPTIONS,
    );
    expect(
      layout.fixed.map(({ index, kind, lane, start, end }) => ({
        index,
        kind,
        lane,
        start,
        end,
      })),
    ).toEqual([
      { index: 0, kind: 'top', lane: 0, start: 0, end: 5 },
      { index: 1, kind: 'top', lane: 1, start: 1, end: 6 },
      { index: 2, kind: 'bottom', lane: 0, start: 2, end: 7 },
      { index: 4, kind: 'top', lane: 0, start: 5.5, end: 10.5 },
    ]);
    expect(layout.dropped).toEqual([3]);
  });

  it('keeps a fixed comment for its own end time, and always places one that must show', () => {
    const layout = layoutTimeline(
      [
        { index: 0, time: 0, kind: 'top', width: 100 },
        { index: 1, time: 0, kind: 'top', width: 100 },
        { index: 2, time: 1, kind: 'top', width: 100, end: 9, always: true },
      ],
      OPTIONS,
    );
    expect(layout.fixed.at(-1)).toMatchObject({
      index: 2,
      lane: 0,
      start: 1,
      end: 9,
    });
    expect(layout.maxFixedSec).toBe(8);
  });

  it('gives the same layout for the same input, and a seeded spread for random distribution', () => {
    const items = randomItems(400, 7);
    const random = {
      ...OPTIONS,
      laneCount: 8,
      distribution: 'random' as const,
    };
    expect(layoutTimeline(items, random)).toEqual(
      layoutTimeline(items, random),
    );
    expect(layoutTimeline(items, random)).not.toEqual(
      layoutTimeline(items, { ...random, seed: 2 }),
    );
    const firstLanes = new Set(
      layoutTimeline(items, random)
        .scroll.slice(0, 40)
        .map((p) => p.lane),
    );
    expect(firstLanes.size).toBeGreaterThan(4);
  });

  it('never lets two comments in one lane touch while they are on screen', () => {
    const options = { ...OPTIONS, laneCount: 6 };
    const layout = layoutTimeline(randomItems(2000, 3), options);
    const byLane = new Map<number, Placement[]>();
    for (const placement of layout.scroll) {
      const lane = byLane.get(placement.lane) ?? [];
      lane.push(placement);
      byLane.set(placement.lane, lane);
    }
    for (const lane of byLane.values()) {
      for (let i = 1; i < lane.length; i++) {
        const ahead = lane[i - 1];
        const behind = lane[i];
        if (ahead.kind !== behind.kind) {
          expect(behind.start).toBeGreaterThanOrEqual(ahead.end);
          continue;
        }
        for (let t = behind.start; t <= ahead.end; t += 0.05) {
          const aheadX = scrollX(ahead, t, options.stageWidth);
          const behindX = scrollX(behind, t, options.stageWidth);
          const separation =
            ahead.kind === 'rtl'
              ? behindX - (aheadX + ahead.width)
              : aheadX - (behindX + behind.width);
          expect(separation).toBeGreaterThanOrEqual(options.gap - 1e-6);
        }
      }
    }
  });
});
