/**
 * 定位（seek）期间的帧同步器。
 *
 * 目标：画面与方向提示始终对应同一帧的原片时刻。
 * - 定位开始时记录目标时刻；定位未完成前，调用方继续沿用上一帧已接受的画面与提示。
 * - 定位期间呈递的帧，只有与“最后一次选择”的目标时刻相符才被接受；
 *   迟到的旧定位帧（例如快速连续拖动时，上一个 seek 才解码出来的帧）一律丢弃，
 *   不得覆盖最后一次选择。
 */
export class FrameSync {
  private pendingTargetMs: number | null = null;
  private lastAcceptedMs: number | null = null;

  /**
   * @param toleranceMs 目标时刻容差。浏览器 seek 落点可能与请求值相差一个帧间隔以内，
   *                    容差内的帧视为本次定位的结果。
   */
  constructor(private readonly toleranceMs = 100) {}

  /** 记录一次新的定位请求（总是以最新目标为准）。 */
  notifySeek(targetMs: number): void {
    this.pendingTargetMs = Math.round(targetMs);
  }

  /**
   * 判定呈递于 mediaTimeMs 的帧是否可用于刷新界面。
   * 返回 true 表示接受；返回 false 表示这是迟到的旧定位帧，应沿用上一帧状态。
   */
  accept(mediaTimeMs: number): boolean {
    const t = Math.round(mediaTimeMs);
    if (this.pendingTargetMs != null) {
      if (Math.abs(t - this.pendingTargetMs) > this.toleranceMs) return false;
      this.pendingTargetMs = null;
    }
    this.lastAcceptedMs = t;
    return true;
  }

  /** 是否处于定位未完成状态（此时应沿用上一帧与对应提示）。 */
  get positioning(): boolean {
    return this.pendingTargetMs != null;
  }

  /** 当前等待落位的目标时刻（毫秒），无定位时为 null。 */
  get pendingTarget(): number | null {
    return this.pendingTargetMs;
  }

  /** 最后一帧被接受的原片时刻（毫秒）。 */
  get currentMs(): number | null {
    return this.lastAcceptedMs;
  }

  reset(): void {
    this.pendingTargetMs = null;
    this.lastAcceptedMs = null;
  }
}
