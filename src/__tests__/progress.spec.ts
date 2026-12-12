import { FacileDanmaku, FacileOptions } from '../danmaku/facile';
import { FlexibleDanmaku } from '../danmaku/flexible';
import type { Container } from '../container';
import type { Direction } from '../types';

let clock = 0;

beforeEach(() => {
  clock = 1000;
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
});

afterEach(() => {
  jest.restoreAllMocks();
});

function options(
  direction: Direction,
  progress?: number,
): FacileOptions<string> {
  return {
    data: 'text',
    rate: 1,
    speed: null,
    duration: 1000,
    direction,
    progress,
    container: { width: 800 } as Container,
    internalStatuses: {
      freeze: false,
      viewStatus: 'show',
      styles: {} as FacileOptions<string>['internalStatuses']['styles'],
    },
    delInTrack: () => {},
  };
}

function fakeNode() {
  return { style: {}, clientWidth: 100, clientHeight: 20 } as HTMLElement;
}

function moving<D extends FacileDanmaku<string>>(danmaku: D): D {
  danmaku.node = fakeNode();
  danmaku.moving = true;
  danmaku.recorder.startTime = clock;
  return danmaku;
}

describe('setProgress', () => {
  it('places a paused scrolling danmaku and keeps it there', () => {
    const danmaku = moving(new FacileDanmaku(options('left')));
    clock += 300;
    danmaku.pause();

    danmaku.setProgress(0.6);
    clock += 500;

    expect(danmaku.paused).toBe(true);
    expect(danmaku.getProgress()).toBeCloseTo(0.6);
    expect(danmaku.node!.style.transform).toBe('translateX(540px)');
  });

  it('carries a moving danmaku on from the new place', () => {
    const danmaku = moving(new FacileDanmaku(options('left')));
    clock += 300;

    danmaku.setProgress(0.1);

    expect(danmaku.paused).toBe(false);
    expect(danmaku.node!.style.transitionDuration).toBe('900ms');
    clock += 400;
    expect(danmaku.getProgress()).toBeCloseTo(0.5);
  });

  it('counts the progress a danmaku was pushed with', () => {
    const danmaku = moving(new FacileDanmaku(options('left', 0.3)));
    danmaku.pause();

    danmaku.setProgress(0.5);

    expect(danmaku.getProgress()).toBeCloseTo(0.5);
    expect(danmaku.node!.style.transform).toBe('translateX(450px)');
  });

  it('hides a paused fixed danmaku outside its run', () => {
    const danmaku = moving(new FlexibleDanmaku(options('none')));
    danmaku.pause();

    danmaku.setProgress(-0.2);
    expect(danmaku.node!.style.visibility).toBe('hidden');

    danmaku.setProgress(0.4);
    expect(danmaku.node!.style.visibility).toBe('visible');
  });

  it('keeps a danmaku placed past its end paused', () => {
    const danmaku = moving(new FacileDanmaku(options('left')));
    clock += 300;

    danmaku.setProgress(1.2);
    danmaku.resume();

    expect(danmaku.paused).toBe(true);
    expect(danmaku.getProgress()).toBeCloseTo(1.2);

    danmaku.setProgress(0.5);
    danmaku.resume();
    expect(danmaku.paused).toBe(false);
  });
});
