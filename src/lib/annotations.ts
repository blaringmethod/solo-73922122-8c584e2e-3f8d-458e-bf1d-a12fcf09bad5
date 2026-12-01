import { isMirroredAt, type Interval } from './segments';

/** 动作朝向（相对原片画面） */
export type Direction = 'left' | 'right';
export const DIRECTIONS: readonly Direction[] = ['left', 'right'];

export interface Annotation {
  id: string;
  /** 起点（含），整数毫秒，原片时间轴 */
  start: number;
  /** 终点（不含），整数毫秒，原片时间轴 */
  end: number;
  /** 动作在原片画面中的朝向 */
  direction: Direction;
  /** 动作说明 */
  note: string;
}

export function flipDirection(d: Direction): Direction {
  return d === 'left' ? 'right' : 'left';
}

/**
 * 屏幕上实际显示的朝向：画面被翻转显示时，方向提示随画面一起翻转。
 */
export function effectiveDirection(direction: Direction, displayedMirrored: boolean): Direction {
  return displayedMirrored ? flipDirection(direction) : direction;
}

/** 时刻 t 命中的标注（含起点、不含终点）。 */
export function activeAnnotations(list: readonly Annotation[], tMs: number): Annotation[] {
  const t = Math.round(tMs);
  return list.filter((a) => t >= a.start && t < a.end);
}

export interface HintView {
  id: string;
  note: string;
  /** 原片标注的朝向 */
  originalDirection: Direction;
  /** 当前画面上应显示的朝向 */
  displayedDirection: Direction;
  /** 当前画面是否处于翻转显示状态 */
  mirrored: boolean;
}

/**
 * 计算某一帧原片时刻应显示的方向提示。
 * 标注以原片方向存储；一条提示横跨镜像边界时，按当前所在段分别求值：
 * 镜像段内随画面翻转，段外保持原样。修改镜像时段不影响标注本身。
 */
export function hintsAt(
  list: readonly Annotation[],
  mirrorSegments: readonly Interval[],
  tMs: number,
  flipEnabled: boolean,
): HintView[] {
  const mirrored = flipEnabled && isMirroredAt(mirrorSegments, tMs);
  return activeAnnotations(list, tMs).map((a) => ({
    id: a.id,
    note: a.note,
    originalDirection: a.direction,
    displayedDirection: effectiveDirection(a.direction, mirrored),
    mirrored,
  }));
}
