import { describe, expect, it } from 'vitest';
import { isMirroredAt, normalizeIntervals, splitIntervalBySegments } from './segments';

describe('normalizeIntervals', () => {
  it('取整并丢弃非法/空区间', () => {
    const out = normalizeIntervals([
      { start: 100.4, end: 200.6 },
      { start: 500, end: 500 }, // 空区间
      { start: 800, end: 300 }, // 终点小于起点
      { start: -50, end: 100 }, // 负起点钳到 0
    ]);
    // {0,100} 与 {100,201} 相邻 → 合并为一段
    expect(out).toEqual([{ start: 0, end: 201 }]);
  });

  it('排序并合并重叠与相邻区间', () => {
    const out = normalizeIntervals([
      { start: 150, end: 300 },
      { start: 0, end: 100 },
      { start: 50, end: 150 },
      { start: 300, end: 400 }, // 与前一段相邻（300 含于新段、不含于旧段）→ 合并
      { start: 1000, end: 1200 },
    ]);
    expect(out).toEqual([
      { start: 0, end: 400 },
      { start: 1000, end: 1200 },
    ]);
  });

  it('传入时长时钳制到 [0, duration]', () => {
    expect(normalizeIntervals([{ start: 500, end: 9000 }], 4000)).toEqual([{ start: 500, end: 4000 }]);
    expect(normalizeIntervals([{ start: 5000, end: 9000 }], 4000)).toEqual([]);
  });
});

describe('isMirroredAt 边界（含起点、不含终点）', () => {
  const segs = normalizeIntervals([
    { start: 1000, end: 2000 },
    { start: 3000, end: 4000 },
  ]);

  it('起点含在内', () => {
    expect(isMirroredAt(segs, 1000)).toBe(true);
    expect(isMirroredAt(segs, 3000)).toBe(true);
  });

  it('终点不含在内', () => {
    expect(isMirroredAt(segs, 2000)).toBe(false);
    expect(isMirroredAt(segs, 4000)).toBe(false);
  });

  it('终点前一毫秒仍在段内', () => {
    expect(isMirroredAt(segs, 1999)).toBe(true);
    expect(isMirroredAt(segs, 3999)).toBe(true);
  });

  it('段间与段外为 false', () => {
    expect(isMirroredAt(segs, 999)).toBe(false);
    expect(isMirroredAt(segs, 2500)).toBe(false);
    expect(isMirroredAt(segs, 5000)).toBe(false);
  });

  it('相邻两段合并后边界连续：100 属于 [100,200)', () => {
    const merged = normalizeIntervals([
      { start: 0, end: 100 },
      { start: 100, end: 200 },
    ]);
    expect(isMirroredAt(merged, 99)).toBe(true);
    expect(isMirroredAt(merged, 100)).toBe(true);
    expect(isMirroredAt(merged, 200)).toBe(false);
  });

  it('输入取整后判定', () => {
    expect(isMirroredAt(segs, 1999.6)).toBe(false); // 2000 → 段外
    expect(isMirroredAt(segs, 999.5)).toBe(true); // 1000（银行家舍入之外的常规四舍五入）→ 段内
  });
});

describe('splitIntervalBySegments（一条提示横跨两段时按各段切分）', () => {
  const segs = normalizeIntervals([
    { start: 1000, end: 2000 },
    { start: 3000, end: 4000 },
  ]);

  it('跨多个镜像段的提示被逐段切开并标注镜像标记', () => {
    const pieces = splitIntervalBySegments({ start: 500, end: 3500 }, segs);
    expect(pieces).toEqual([
      { start: 500, end: 1000, mirrored: false },
      { start: 1000, end: 2000, mirrored: true },
      { start: 2000, end: 3000, mirrored: false },
      { start: 3000, end: 3500, mirrored: true },
    ]);
  });

  it('提示与镜像段完全重合 → 单个镜像片段', () => {
    expect(splitIntervalBySegments({ start: 1000, end: 2000 }, segs)).toEqual([
      { start: 1000, end: 2000, mirrored: true },
    ]);
  });

  it('提示不与任何镜像段相交 → 单个非镜像片段', () => {
    expect(splitIntervalBySegments({ start: 2100, end: 2900 }, segs)).toEqual([
      { start: 2100, end: 2900, mirrored: false },
    ]);
  });

  it('边界恰好相接时不产生空片段', () => {
    const pieces = splitIntervalBySegments({ start: 2000, end: 3000 }, segs);
    expect(pieces).toEqual([{ start: 2000, end: 3000, mirrored: false }]);
  });

  it('切分结果完整覆盖原区间且不重叠', () => {
    const iv = { start: 0, end: 5000 };
    const pieces = splitIntervalBySegments(iv, segs);
    expect(pieces[0].start).toBe(iv.start);
    expect(pieces[pieces.length - 1].end).toBe(iv.end);
    for (let i = 1; i < pieces.length; i++) {
      expect(pieces[i].start).toBe(pieces[i - 1].end);
    }
  });
});
