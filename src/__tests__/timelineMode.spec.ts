/**
 * @jest-environment jsdom
 */
import { createTimeline } from '../index';
import type { TimelineManager, TimelineItem } from '../timeline/manager';

// jsdom has no Web Animations, so each node records the one it was given.
class FakeAnimation {
  public playState: 'running' | 'paused' | 'idle' = 'running';
  public playbackRate = 1;
  public currentTimeWrites = 0;
  private _currentTime = 0;
  public constructor(
    public keyframes: Keyframe[],
    public options: KeyframeAnimationOptions,
  ) {}
  public get currentTime() {
    return this._currentTime;
  }
  public set currentTime(value: number) {
    this._currentTime = value;
    this.currentTimeWrites++;
  }
  public play() {
    this.playState = 'running';
  }
  public pause() {
    this.playState = 'paused';
  }
  public cancel() {
    this.playState = 'idle';
  }
}

const animations = new WeakMap<Element, FakeAnimation>();

beforeAll(() => {
  Element.prototype.animate = function (keyframes, options) {
    const animation = new FakeAnimation(
      keyframes as Keyframe[],
      options as KeyframeAnimationOptions,
    );
    animations.set(this, animation);
    return animation as unknown as Animation;
  };
});

// Drives every manager in a test one animation frame at a time.
class Frames {
  public static all: Frames[] = [];
  public time = 0;
  private _pending: (() => void) | null = null;
  public constructor() {
    Frames.all.push(this);
  }
  public request(callback: () => void) {
    this._pending = callback;
    return 1;
  }
  public cancel() {
    this._pending = null;
  }
  public now() {
    return this.time;
  }
  public step(ms: number) {
    this.time += ms;
    const pending = this._pending;
    this._pending = null;
    if (pending) pending();
  }
}

function frame(ms = 16) {
  for (const frames of Frames.all) {
    frames.step(ms);
  }
}

interface Clock {
  time: number;
  playing: boolean;
  rate: number;
}

function scroll(text: string, time: number): TimelineItem<string> {
  return { data: text, time, width: 100 };
}

const ITEMS: TimelineItem<string>[] = [
  scroll('a', 0),
  scroll('b', 2),
  scroll('c', 6),
  scroll('d', 30),
  { data: 'pinned', time: 4, width: 80, kind: 'top', duration: 5000 },
];

async function flush() {
  for (let i = 0; i < 50; i++) {
    await Promise.resolve();
  }
}

function setup(items = ITEMS, height = 96) {
  const parent = document.createElement('div');
  parent.style.width = '1000px';
  parent.style.height = `${height}px`;
  document.body.appendChild(parent);
  const created: string[] = [];
  const destroyed: string[] = [];
  const frames = new Frames();
  const manager = createTimeline<string>({
    trackHeight: 32,
    duration: 10000,
    distribution: 'order',
    frames,
    plugin: {
      $createNode(dm, node) {
        node.textContent = dm.data;
        created.push(dm.data);
      },
      $destroyed(dm) {
        destroyed.push(dm.data);
      },
    },
  });
  manager.mount(parent);
  const clock: Clock = { time: 0, playing: false, rate: 1 };
  manager.setTimeline(items);
  manager.setClock({
    time: () => clock.time,
    playing: () => clock.playing,
    rate: () => clock.rate,
  });
  return { manager, clock, parent, frames, created, destroyed };
}

function nodes(manager: TimelineManager<string>) {
  return Array.from(manager.container.node.children) as HTMLElement[];
}

function onScreen(manager: TimelineManager<string>) {
  return nodes(manager)
    .map((node) => node.textContent)
    .sort();
}

function animationOf(manager: TimelineManager<string>, text: string) {
  const node = nodes(manager).find((n) => n.textContent === text);
  return node ? animations.get(node) : undefined;
}

function picture(manager: TimelineManager<string>) {
  return nodes(manager)
    .map((node) => {
      const animation = animations.get(node);
      return `${node.textContent} ${node.style.top} ${animation?.currentTime}`;
    })
    .sort();
}

describe('timeline mode', () => {
  afterEach(() => {
    document.body.replaceChildren();
    Frames.all.length = 0;
  });

  it('shows the danmaku on screen at the clock time, at that point of their run', () => {
    const { manager, clock } = setup();
    clock.time = 3;
    frame();

    expect(onScreen(manager)).toEqual(['a', 'b']);
    const a = animationOf(manager, 'a')!;
    expect(a.currentTime).toBe(3000);
    expect(a.options.duration).toBe(10000);
    expect(a.playState).toBe('paused');
    expect(a.keyframes).toEqual([
      { transform: 'translate(1000px, -50%)' },
      { transform: 'translate(-100px, -50%)' },
    ]);
  });

  it('shows the same picture for a time however the clock got there', async () => {
    const { manager, clock } = setup();
    clock.time = 8;
    frame();
    const first = picture(manager);
    for (const time of [1, 14, 0, 9.5, 3]) {
      clock.time = time;
      frame();
      await flush();
    }
    clock.time = 8;
    frame();
    await flush();

    expect(picture(manager)).toEqual(first);
    expect(onScreen(manager)).toEqual(['a', 'b', 'c', 'pinned']);
  });

  it('moves the picture with the offset as it would with the clock', async () => {
    const shifted = setup();
    shifted.clock.time = 2;
    shifted.manager.setOffset(-6);
    frame();
    const direct = setup();
    direct.clock.time = 8;
    frame();

    expect(picture(shifted.manager)).toEqual(picture(direct.manager));
  });

  it('moves the danmaku as soon as the offset is set', () => {
    const { manager, clock } = setup();
    clock.time = 3;
    frame();
    manager.setOffset(1);

    expect(animationOf(manager, 'a')!.currentTime).toBe(2000);
  });

  it('shows danmaku from far away when the offset moves that far', async () => {
    const { manager, clock, destroyed } = setup();
    clock.time = 3;
    frame();
    manager.setOffset(-28);
    frame();
    await flush();

    expect(onScreen(manager)).toEqual(['d']);
    expect(destroyed.sort()).toEqual(['a', 'b']);
  });

  it('leaves the animations to run during steady playback', () => {
    const { manager, clock } = setup();
    clock.time = 3;
    clock.playing = true;
    frame();
    const a = animationOf(manager, 'a')!;
    expect(a.playState).toBe('running');
    const writes = a.currentTimeWrites;

    for (let i = 0; i < 30; i++) {
      clock.time += 0.016;
      frame();
    }
    expect(a.currentTimeWrites).toBe(writes);
  });

  it('places the danmaku again when playback jumps or changes rate', () => {
    const { manager, clock } = setup();
    clock.time = 3;
    clock.playing = true;
    frame();
    const a = animationOf(manager, 'a')!;

    clock.time = 5;
    frame();
    expect(a.currentTime).toBe(5000);

    clock.time += 0.016;
    clock.rate = 2;
    frame();
    expect(a.playbackRate).toBe(2);
  });

  it('holds the danmaku still when the clock pauses or stalls', () => {
    const { manager, clock } = setup();
    clock.time = 3;
    clock.playing = true;
    frame();
    const a = animationOf(manager, 'a')!;

    for (let i = 0; i < 20; i++) {
      frame();
    }
    expect(a.playState).toBe('paused');
    expect(a.currentTime).toBe(3000);

    clock.time = 3.016;
    frame();
    expect(a.playState).toBe('running');
    clock.playing = false;
    clock.time = 3.5;
    frame();
    expect(a.playState).toBe('paused');
    expect(a.currentTime).toBe(3500);
  });

  it('keeps a paused danmaku still while the media plays', () => {
    const { manager, clock } = setup();
    clock.time = 3;
    clock.playing = true;
    frame();
    manager.each((dm) => {
      if (dm.data === 'a') dm.pause();
    });
    clock.time = 5;
    frame();

    expect(animationOf(manager, 'a')!.playState).toBe('paused');
    expect(animationOf(manager, 'b')!.playState).toBe('running');
  });

  it('keeps its danmaku when options are set to what they already are', async () => {
    const { manager, clock, destroyed } = setup();
    clock.time = 3;
    frame();
    manager.updateOptions({ duration: 10000, limits: {} });
    frame();
    await flush();

    expect(destroyed).toEqual([]);
  });

  it('leaves push mode alone', () => {
    const { manager } = setup();
    expect('push' in manager).toBe(false);
  });

  it('centres a top danmaku in its row and removes it when its time is up', async () => {
    const { manager, clock } = setup();
    clock.time = 5;
    frame();
    const pinned = nodes(manager).find((n) => n.textContent === 'pinned')!;
    expect(pinned.style.transform).toBe(
      'translate(calc(500px - 50%), calc(15.5px - 50%))',
    );

    clock.time = 9.5;
    frame();
    await flush();
    expect(onScreen(manager)).not.toContain('pinned');
  });

  it("runs danmu's own lifecycle for the danmaku it shows", async () => {
    const { manager, clock, created, destroyed } = setup();
    clock.time = 3;
    frame();
    clock.time = 13;
    frame();
    await flush();

    expect(created.sort()).toEqual(['a', 'b', 'c']);
    expect(destroyed.sort()).toEqual(['a', 'b']);
    expect(manager.len().view).toBe(1);
  });

  it('hides and shows its danmaku with the manager', async () => {
    const { manager, clock } = setup();
    clock.time = 3;
    frame();
    await manager.hide();
    expect(nodes(manager).map((n) => n.style.visibility)).toEqual([
      'hidden',
      'hidden',
    ]);

    clock.time = 7;
    frame();
    const c = nodes(manager).find((n) => n.textContent === 'c')!;
    expect(c.style.visibility).toBe('hidden');
  });

  it('lays the danmaku out again when the stage changes size', async () => {
    const { manager, clock, parent } = setup(
      [scroll('a', 0), scroll('b', 0), scroll('c', 0)],
      96,
    );
    clock.time = 1;
    frame();
    expect(onScreen(manager)).toEqual(['a', 'b', 'c']);

    parent.style.height = '64px';
    manager.format();
    frame();
    await flush();
    expect(onScreen(manager)).toEqual(['a', 'b']);
    expect(manager.stats()).toEqual({ total: 3, dropped: 1, view: 2 });
  });

  it('stops and removes its danmaku when the clock is unset', async () => {
    const { manager, clock } = setup();
    clock.time = 3;
    frame();
    manager.setClock(null);
    await flush();
    frame();

    expect(onScreen(manager)).toEqual([]);
  });
});
