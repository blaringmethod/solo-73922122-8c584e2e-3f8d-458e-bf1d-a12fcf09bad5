import { describe, expect, it } from 'vitest';
import { FrameSync } from './frameSync';

describe('FrameSync 连续定位与边界', () => {
  it('正常播放（无定位）时逐帧接受', () => {
    const s = new FrameSync(100);
    expect(s.accept(0)).toBe(true);
    expect(s.accept(33)).toBe(true);
    expect(s.accept(66)).toBe(true);
    expect(s.currentMs).toBe(66);
    expect(s.positioning).toBe(false);
  });

  it('定位未完成时沿用上一帧，落位帧到达后才更新', () => {
    const s = new FrameSync(100);
    s.accept(0);
    s.accept(40);
    s.notifySeek(5000);
    expect(s.positioning).toBe(true);
    // 定位期间呈递的旧位置帧：拒绝，保持上一帧
    expect(s.accept(80)).toBe(false);
    expect(s.currentMs).toBe(40);
    // 落位帧到达
    expect(s.accept(5000)).toBe(true);
    expect(s.positioning).toBe(false);
    expect(s.currentMs).toBe(5000);
  });

  it('迟到的旧定位帧不能覆盖最后一次选择', () => {
    const s = new FrameSync(100);
    s.accept(0);
    s.notifySeek(5000); // 用户先拖到 5s
    s.notifySeek(9000); // 未落位又改到 9s
    expect(s.accept(5000)).toBe(false); // 旧定位的迟到帧
    expect(s.currentMs).toBe(0);
    expect(s.positioning).toBe(true);
    expect(s.accept(9000)).toBe(true); // 最后一次选择落位
    expect(s.currentMs).toBe(9000);
  });

  it('落位后再次定位，上一位置的迟到帧同样被拒绝', () => {
    const s = new FrameSync(100);
    s.accept(0);
    s.notifySeek(9000);
    expect(s.accept(9000)).toBe(true);
    s.notifySeek(1200);
    expect(s.accept(9000)).toBe(false); // 来自旧位置的迟到帧
    expect(s.currentMs).toBe(9000);
    expect(s.accept(1200)).toBe(true);
  });

  it('连续拖动（scrubbing）只认最新目标', () => {
    const s = new FrameSync(100);
    s.accept(0);
    for (const t of [1000, 2000, 3000, 4000]) s.notifySeek(t);
    expect(s.accept(1000)).toBe(false);
    expect(s.accept(2000)).toBe(false);
    expect(s.accept(3000)).toBe(false);
    expect(s.accept(4000)).toBe(true);
    expect(s.positioning).toBe(false);
  });

  it('容差边界：容差内接受，容差外拒绝', () => {
    const s = new FrameSync(100);
    s.notifySeek(1000);
    expect(s.accept(1100)).toBe(true); // 恰好容差边界 → 接受

    const s2 = new FrameSync(100);
    s2.notifySeek(1000);
    expect(s2.accept(1101)).toBe(false); // 超出容差 → 拒绝

    const s3 = new FrameSync(100);
    s3.notifySeek(1000);
    expect(s3.accept(901)).toBe(true); // 负向容差内（落点略早于目标）
  });

  it('落位后恢复正常逐帧接受', () => {
    const s = new FrameSync(100);
    s.notifySeek(2000);
    expect(s.accept(2000)).toBe(true);
    expect(s.accept(2033)).toBe(true);
    expect(s.accept(2066)).toBe(true);
  });

  it('reset 清空定位与历史', () => {
    const s = new FrameSync(100);
    s.accept(100);
    s.notifySeek(5000);
    s.reset();
    expect(s.positioning).toBe(false);
    expect(s.currentMs).toBeNull();
    expect(s.accept(0)).toBe(true);
  });
});
