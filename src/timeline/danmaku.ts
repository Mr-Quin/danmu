import { ids, INTERNAL_FLAG } from '../utils';
import type { StyleKey, Position } from '../types';
import {
  createTimelineDanmakuLifeCycle,
  type TimelineDanmakuPlugin,
  type TimelineManagerLifeCycle,
} from './lifeCycle';

/** Where a danmaku should be shown, read from the media clock. */
export interface TimelineState {
  /** Media seconds. */
  time: number;
  playing: boolean;
  /** Playback rate of the media. */
  rate: number;
}

export type TimelineKind = 'scroll' | 'top' | 'bottom';

export interface TimelineDanmakuOptions<T> {
  data: T;
  kind: TimelineKind;
  /** Media seconds the danmaku is on screen from and until. */
  start: number;
  end: number;
  styles: Record<string, string>;
  hidden: boolean;
  managerLifecycle: TimelineManagerLifeCycle<T>['lifecycle'];
}

/**
 * A danmaku shown by a timeline manager. A scrolling one moves with a Web
 * Animation whose time is the media time, so the compositor moves it during
 * playback and the manager can put it at any point of its run. The manager
 * creates and destroys it as the media time enters and leaves its span.
 */
export class TimelineDanmaku<T> {
  public data: T;
  public kind: TimelineKind;
  public start: number;
  public end: number;
  public paused = false;
  public node: HTMLElement | null = null;
  public position: Position = { x: 0, y: 0 };
  public pluginSystem = createTimelineDanmakuLifeCycle<TimelineDanmaku<T>>();
  private _animation: Animation | null = null;
  private _manager: TimelineManagerLifeCycle<T>['lifecycle'];

  public constructor(private _options: TimelineDanmakuOptions<T>) {
    this.data = _options.data;
    this.kind = _options.kind;
    this.start = _options.start;
    this.end = _options.end;
    this._manager = _options.managerLifecycle;
  }

  /**
   * @internal
   */
  public _createNode() {
    if (this.node) return;
    const node = document.createElement('div');
    this.node = node;
    (node as any).__danmaku__ = this;
    node.style.position = 'absolute';
    node.style.left = '0';
    node.style.top = '0';
    for (const key in this._options.styles) {
      this.setStyle(key as StyleKey, this._options.styles[key]);
    }
    if (this._options.hidden) this.hide(INTERNAL_FLAG);
    this.pluginSystem.lifecycle.createNode.emit(this, node);
    this._manager.$createNode.emit(this, node);
  }

  /**
   * @internal
   */
  public _appendNode(container: HTMLElement) {
    if (!this.node) return;
    container.appendChild(this.node);
    this.pluginSystem.lifecycle.appendNode.emit(this, this.node);
    this._manager.$appendNode.emit(this, this.node);
  }

  /**
   * Starts a scrolling danmaku moving from `from` to `to` px over its span.
   * @internal
   */
  public _scroll(y: number, from: number, to: number, state: TimelineState) {
    if (!this.node) return;
    this.position = { x: from, y };
    this.setStyle('top', `${y}px`);
    this._animation = this.node.animate(
      [
        { transform: `translate(${from}px, -50%)` },
        { transform: `translate(${to}px, -50%)` },
      ],
      {
        duration: (this.end - this.start) * 1000,
        easing: 'linear',
        fill: 'both',
      },
    );
    this._sync(state);
  }

  /**
   * Centres a top or bottom danmaku on `centre` by its own size, which may
   * not be known until it renders.
   * @internal
   */
  public _fix(centre: Position) {
    this.position = centre;
    this.setStyle(
      'transform',
      `translate(calc(${centre.x}px - 50%), calc(${centre.y}px - 50%))`,
    );
  }

  /**
   * Puts a scrolling danmaku where `state` has it.
   * @internal
   */
  public _sync(state: TimelineState) {
    const animation = this._animation;
    if (!animation) return;
    animation.playbackRate = state.rate > 0 ? state.rate : 1;
    animation.currentTime = (state.time - this.start) * 1000;
    if (state.playing && !this.paused) {
      animation.play();
    } else {
      animation.pause();
    }
  }

  /**
   * How far the danmaku is through its time on screen: 0 as it appears, 1
   * as it goes.
   */
  public getProgress() {
    if (!this._animation) return 0;
    const ms = (this.end - this.start) * 1000;
    return Number(this._animation.currentTime ?? 0) / ms;
  }

  /** Holds the danmaku still while the media plays on. */
  public pause(_flag?: Symbol) {
    if (this.paused) return;
    this.paused = true;
    this._animation?.pause();
    if (_flag !== INTERNAL_FLAG) {
      this.pluginSystem.lifecycle.pause.emit(this);
      this._manager.$pause.emit(this);
    }
  }

  /**
   * Lets a paused danmaku follow the media again. It catches up the next
   * time the manager places its danmaku, for example on a seek.
   */
  public resume(_flag?: Symbol) {
    if (!this.paused) return;
    this.paused = false;
    this._animation?.play();
    if (_flag !== INTERNAL_FLAG) {
      this.pluginSystem.lifecycle.resume.emit(this);
      this._manager.$resume.emit(this);
    }
  }

  public hide(_flag?: Symbol) {
    this.setStyle('visibility', 'hidden');
    if (_flag !== INTERNAL_FLAG) {
      this.pluginSystem.lifecycle.hide.emit(this);
      this._manager.$hide.emit(this);
    }
  }

  public show(_flag?: Symbol) {
    this.setStyle('visibility', 'visible');
    if (_flag !== INTERNAL_FLAG) {
      this.pluginSystem.lifecycle.show.emit(this);
      this._manager.$show.emit(this);
    }
  }

  public getWidth() {
    return (this.node && this.node.clientWidth) || 0;
  }

  public getHeight() {
    return (this.node && this.node.clientHeight) || 0;
  }

  public setStyle<K extends StyleKey>(key: K, val: CSSStyleDeclaration[K]) {
    if (!this.node) return;
    this.node.style[key] = val;
  }

  public async destroy(mark?: unknown) {
    await this.pluginSystem.lifecycle.beforeDestroy.emit(this, mark);
    await this._manager.$beforeDestroy.emit(this, mark);
    if (this._animation) {
      this._animation.cancel();
      this._animation = null;
    }
    const node = this.node;
    if (node && node.parentNode) {
      node.parentNode.removeChild(node);
      this.pluginSystem.lifecycle.removeNode.emit(this, node);
      this._manager.$removeNode.emit(this, node);
    }
    this.pluginSystem.lifecycle.destroyed.emit(this, mark);
    this._manager.$destroyed.emit(this, mark);
    this.node = null;
  }

  public use(
    plugin:
      | TimelineDanmakuPlugin<T>
      | ((danmaku: this) => TimelineDanmakuPlugin<T>),
  ) {
    if (typeof plugin === 'function') plugin = plugin(this);
    if (!plugin.name) {
      plugin.name = `__timeline_danmaku_plugin_${ids.danmu++}__`;
    }
    this.pluginSystem.useRefine(plugin);
    return plugin as TimelineDanmakuPlugin<T> & { name: string };
  }

  public remove(pluginName: string) {
    this.pluginSystem.remove(pluginName);
  }
}
