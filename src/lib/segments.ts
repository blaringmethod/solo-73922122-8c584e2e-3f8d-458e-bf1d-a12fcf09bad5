/**
 * 时间区间工具。所有区间均为整数毫秒、含起点、不含终点：[start, end)。
 */
export interface Interval {
  /** 起点（含），整数毫秒 */
  start: number;
  /** 终点（不含），整数毫秒 */
  end: number;
}

/**
 * 规范化区间列表：取整、丢弃非法/空区间、按起点排序、合并重叠与相邻区间。
 * 传入 durationMs 时把区间钳制到 [0, durationMs]。
 */
export function normalizeIntervals(list: readonly Interval[], durationMs?: number): Interval[] {
  const limit = durationMs != null && Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : null;
  const cleaned = list
    .map((iv) => ({ start: Math.round(iv.start), end: Math.round(iv.end) }))
    .filter((iv) => Number.isFinite(iv.start) && Number.isFinite(iv.end))
    .map((iv) => ({
      start: Math.max(0, iv.start),
      end: limit != null ? Math.min(iv.end, limit) : iv.end,
    }))
    .filter((iv) => iv.end > iv.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: Interval[] = [];
  for (const iv of cleaned) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) {
      if (iv.end > last.end) last.end = iv.end;
    } else {
      merged.push({ ...iv });
    }
  }
  return merged;
}

/** 判断整数毫秒时刻 t 是否落在任一镜像段内（含起点、不含终点）。 */
export function isMirroredAt(segments: readonly Interval[], tMs: number): boolean {
  const t = Math.round(tMs);
  for (const seg of segments) {
    if (t >= seg.start && t < seg.end) return true;
  }
  return false;
}

export interface SplitPiece extends Interval {
  /** 该片段是否落在镜像段内 */
  mirrored: boolean;
}

/**
 * 把区间 iv 在所有镜像段边界处切开，每段标注是否镜像。
 * 用于“一条提示横跨两段时按各段显示”：同一提示在镜像部分与非镜像部分分别渲染。
 */
export function splitIntervalBySegments(iv: Interval, segments: readonly Interval[]): SplitPiece[] {
  const bounds = new Set<number>([Math.round(iv.start), Math.round(iv.end)]);
  for (const seg of segments) {
    if (seg.start > iv.start && seg.start < iv.end) bounds.add(seg.start);
    if (seg.end > iv.start && seg.end < iv.end) bounds.add(seg.end);
  }
  const sorted = [...bounds].sort((a, b) => a - b);
  const pieces: SplitPiece[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (end <= start) continue;
    // 片段整体落在某段内或外（已在所有边界处切开），用片段起点判定即可
    pieces.push({ start, end, mirrored: isMirroredAt(segments, start) });
  }
  return pieces;
}
