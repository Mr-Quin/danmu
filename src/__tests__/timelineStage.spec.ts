/**
 * @jest-environment jsdom
 */
import { createTimeline, type TimelineComment } from '../timeline/timeline';
import { scrollX } from '../timeline/layout';

interface Fake {
  time: number;
  playing: boolean;
  rate: number;
}

function setup(comments: TimelineComment<string>[]) {
  const clock: Fake = { time: 0, playing: false, rate: 1 };
  let now = 0;
  let pending: (() => void) | null = null;
  const rendered: string[] = [];
  const released: string[] = [];
  const parent = document.createElement('div');
  parent.style.width = '1000px';
  parent.style.height = '96px';
  document.body.appendChild(parent);
  const timeline = createTimeline<string>({
    trackHeight: 32,
    gap: 0,
    overlap: 0,
    distribution: 'order',
    maxOnScreen: 100,
    runSec: 10,
    fixedSec: 5,
    render: (node, comment) => {
      node.textContent = comment.data;
      rendered.push(comment.data);
    },
    release: (_node, comment) => {
      released.push(comment.data);
    },
    scheduler: {
      request: (callback) => {
        pending = callback;
        return 1;
      },
      cancel: () => {
        pending = null;
      },
      now: () => now,
    },
  });
  timeline.mount(parent);
  timeline.setClock({
    time: () => clock.time,
    playing: () => clock.playing,
    rate: () => clock.rate,
  });
  timeline.setComments(comments);

  const frame = (ms = 16) => {
    now += ms;
    const run = pending;
    pending = null;
    run?.();
  };
  const nodes = () =>
    Array.from(
      timeline.container.node.querySelectorAll<HTMLElement>(
        '[data-danmu-timeline]',
      ),
    );
  const byText = (text: string) =>
    nodes().find((node) => node.textContent === text);
  const xOf = (text: string) => {
    const match = /translateX\((-?[\d.]+)px\)/.exec(
      byText(text)?.style.transform ?? '',
    );
    return match ? Number(match[1]) : Number.NaN;
  };
  const picture = () =>
    nodes()
      .map(
        (node) =>
          `${node.textContent} ${node.style.transform} ${node.style.top}`,
      )
      .sort();
  return {
    clock,
    timeline,
    frame,
    nodes,
    byText,
    xOf,
    picture,
    rendered,
    released,
  };
}

function scroll(data: string, time: number): TimelineComment<string> {
  return { data, time, kind: 'rtl', width: 100 };
}

const COMMENTS = [
  scroll('a', 0),
  scroll('b', 2),
  scroll('c', 6),
  scroll('d', 12),
  { data: 'top', time: 4, kind: 'top', width: 80 } as TimelineComment<string>,
];

function placement(start: number) {
  return {
    index: 0,
    kind: 'rtl' as const,
    lane: 0,
    start,
    end: start + 10,
    width: 100,
  };
}

describe('timeline stage', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('draws the danmaku on screen at the clock time, where their run puts them', () => {
    const stage = setup(COMMENTS);
    stage.clock.time = 3;
    stage.frame();
    expect(
      stage
        .nodes()
        .map((node) => node.textContent)
        .sort(),
    ).toEqual(['a', 'b']);
    expect(stage.xOf('a')).toBeCloseTo(scrollX(placement(0), 3, 1000));
    expect(stage.xOf('b')).toBeCloseTo(scrollX(placement(2), 3, 1000));
    expect(stage.byText('a')?.style.transition).toBe('none');
  });

  it('shows the same picture for the same time however the clock got there', () => {
    const stage = setup(COMMENTS);
    stage.clock.time = 8;
    stage.frame();
    const first = stage.picture();
    for (const time of [1, 14, 0, 9.5, 3]) {
      stage.clock.time = time;
      stage.frame();
    }
    stage.clock.time = 8;
    stage.frame();
    expect(stage.picture()).toEqual(first);
    expect(
      stage
        .nodes()
        .map((node) => node.textContent)
        .sort(),
    ).toEqual(['a', 'b', 'c', 'top']);
  });

  it('moves the picture with the offset as it would with the clock', () => {
    const shifted = setup(COMMENTS);
    shifted.clock.time = 5;
    shifted.timeline.setOffset(-3);
    shifted.frame();
    const direct = setup(COMMENTS);
    direct.clock.time = 8;
    direct.frame();
    expect(shifted.picture()).toEqual(direct.picture());
  });

  it('lets the browser animate scrolling danmaku while the clock plays steadily', () => {
    const stage = setup(COMMENTS);
    stage.clock.time = 3;
    stage.clock.playing = true;
    stage.frame();
    const a = stage.byText('a');
    expect(a?.style.transition).toBe('transform 7000ms linear');
    expect(a?.style.transform).toBe('translateX(-100px)');

    for (let i = 0; i < 30; i++) {
      stage.clock.time += 0.016;
      stage.frame(16);
    }
    expect(stage.byText('a')).toBe(a);
    expect(a?.style.transition).toBe('transform 7000ms linear');
  });

  it('starts a danmaku moving when its time comes during playback', () => {
    const stage = setup(COMMENTS);
    stage.clock.time = 5.9;
    stage.clock.playing = true;
    stage.frame();
    expect(stage.byText('c')).toBeUndefined();
    for (let i = 0; i < 10; i++) {
      stage.clock.time += 0.016;
      stage.frame(16);
    }
    expect(stage.byText('c')?.style.transition).toMatch(
      /^transform 99\d\dms linear$/,
    );
  });

  it('follows the seek bar while the video plays, and freezes when it stalls', () => {
    const stage = setup(COMMENTS);
    stage.clock.time = 3;
    stage.clock.playing = true;
    stage.frame();
    stage.clock.time = 7;
    stage.frame();
    expect(stage.byText('c')).toBeDefined();
    expect(stage.byText('a')?.style.transition).toBe('transform 3000ms linear');

    for (let i = 0; i < 10; i++) {
      stage.frame(16);
    }
    expect(stage.byText('a')?.style.transition).toBe('none');
    expect(stage.xOf('a')).toBeCloseTo(scrollX(placement(0), 7, 1000));
  });

  it('holds still where the clock paused', () => {
    const stage = setup(COMMENTS);
    stage.clock.time = 3;
    stage.clock.playing = true;
    stage.frame();
    stage.clock.playing = false;
    stage.clock.time = 3.5;
    stage.frame();
    expect(stage.byText('a')?.style.transition).toBe('none');
    expect(stage.xOf('a')).toBeCloseTo(scrollX(placement(0), 3.5, 1000));
  });

  it('centres fixed danmaku in their slot', () => {
    const stage = setup(COMMENTS);
    stage.clock.time = 4;
    stage.frame();
    const top = stage.byText('top');
    expect(top?.style.top).toBe('0px');
    expect(top?.style.left).toBe('50%');
    expect(top?.style.transform).toBe('translateX(-50%)');
  });

  it('renders a danmaku when it comes on screen and releases it when it leaves', () => {
    const stage = setup(COMMENTS);
    stage.clock.time = 3;
    stage.frame();
    stage.clock.time = 11;
    stage.frame();
    expect(stage.rendered.sort()).toEqual(['a', 'b', 'c']);
    expect(stage.released.sort()).toEqual(['a']);
    stage.timeline.destroy();
    expect(stage.released.sort()).toEqual(['a', 'b', 'c']);
  });

  it('lays out again for a new stage size', () => {
    const stage = setup([scroll('a', 0), scroll('b', 0), scroll('c', 0)]);
    stage.clock.time = 1;
    stage.frame();
    expect(stage.nodes()).toHaveLength(3);
    const parent = stage.timeline.container.node.parentElement!;
    parent.style.height = '64px';
    stage.timeline.resize();
    stage.frame();
    expect(stage.nodes()).toHaveLength(2);
  });
});

describe('timeline stats', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('counts comments laid out, dropped and on screen', () => {
    const stage = setup([
      scroll('a', 0),
      scroll('b', 0),
      scroll('c', 0),
      scroll('d', 0),
    ]);
    stage.clock.time = 1;
    stage.frame();
    expect(stage.timeline.stats()).toEqual({
      total: 4,
      dropped: 1,
      onScreen: 3,
    });
  });
});
