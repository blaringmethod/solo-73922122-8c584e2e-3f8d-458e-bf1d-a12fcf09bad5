import { FrameSync } from './lib/frameSync';

type RvfcVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, metadata: { mediaTime: number }) => void) => number;
};

export interface PlayerCallbacks {
  /** 每一帧被接受（即实际显示）时回调，参数为该帧的原片时刻（毫秒）。 */
  onFrame(tMs: number): void;
  /** 定位状态变化：开始时携带目标时刻，落位后携带 null。 */
  onPositioning(positioning: boolean, targetMs: number | null): void;
}

/**
 * 视频播放器封装。
 * 通过 requestVideoFrameCallback（不支持时退回 rAF）按帧取原片时刻，
 * 交给 FrameSync 判定：定位期间沿用上一帧，迟到的旧定位帧不覆盖最新选择。
 */
export class Player {
  private video: RvfcVideo;
  private sync = new FrameSync(100);
  private cb: PlayerCallbacks;
  private lastEmittedMs: number | null = null;
  private fpsEstimate = 30;
  private lastAcceptedFrameMs: number | null = null;

  constructor(video: HTMLVideoElement, cb: PlayerCallbacks) {
    this.video = video;
    this.cb = cb;

    video.addEventListener('seeking', () => {
      // seeking 触发时 currentTime 已是本次定位的目标时刻
      this.sync.notifySeek(this.video.currentTime * 1000);
      this.cb.onPositioning(true, this.sync.pendingTarget);
    });
    video.addEventListener('seeked', () => {
      // 兜底：部分浏览器暂停时不触发 rVFC。此时 currentTime 是最新目标，
      // 用它落位；迟到的旧定位帧随后仍会被 FrameSync 拒绝。
      this.accept(this.video.currentTime * 1000);
    });
  }

  /** 启动逐帧回调循环。 */
  start(): void {
    if (typeof this.video.requestVideoFrameCallback === 'function') {
      const loop = (_now: number, meta: { mediaTime: number }) => {
        this.accept(meta.mediaTime * 1000);
        this.video.requestVideoFrameCallback!(loop);
      };
      this.video.requestVideoFrameCallback(loop);
    } else {
      const loop = () => {
        this.accept(this.video.currentTime * 1000);
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }
  }

  private accept(tMs: number): void {
    const wasPositioning = this.sync.positioning;
    if (!this.sync.accept(tMs)) return; // 迟到的旧定位帧：沿用上一帧与提示

    const rounded = Math.round(tMs);
    // 用连续呈递帧的间隔估计帧率（供逐帧步进使用）
    if (this.lastAcceptedFrameMs != null) {
      const delta = rounded - this.lastAcceptedFrameMs;
      if (delta >= 5 && delta <= 500) {
        this.fpsEstimate = this.fpsEstimate * 0.8 + (1000 / delta) * 0.2;
      }
    }
    this.lastAcceptedFrameMs = rounded;

    if (rounded !== this.lastEmittedMs) {
      this.lastEmittedMs = rounded;
      this.cb.onFrame(rounded);
    }
    if (wasPositioning && !this.sync.positioning) {
      this.cb.onPositioning(false, null);
    }
  }

  get durationMs(): number | null {
    const d = this.video.duration;
    return Number.isFinite(d) ? Math.round(d * 1000) : null;
  }

  /** 定位到指定原片时刻（毫秒）。 */
  seekTo(tMs: number): void {
    const duration = this.durationMs;
    if (duration == null) return;
    const clamped = Math.min(Math.max(0, Math.round(tMs)), duration);
    this.video.currentTime = clamped / 1000;
  }

  /** 逐帧步进（按估计帧率）。 */
  stepFrames(n: number): void {
    if (this.durationMs == null) return;
    this.video.pause();
    const base = this.lastEmittedMs ?? Math.round(this.video.currentTime * 1000);
    this.seekTo(base + (n * 1000) / this.fpsEstimate);
  }

  /** 更换视频后重置同步状态。 */
  reset(): void {
    this.sync.reset();
    this.lastEmittedMs = null;
    this.lastAcceptedFrameMs = null;
    this.fpsEstimate = 30;
  }
}
