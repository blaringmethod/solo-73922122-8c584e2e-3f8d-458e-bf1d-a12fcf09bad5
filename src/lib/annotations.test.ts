import { describe, expect, it } from 'vitest';
import {
  activeAnnotations,
  effectiveDirection,
  flipDirection,
  hintsAt,
  type Annotation,
} from './annotations';
import { normalizeIntervals } from './segments';

const ann = (over: Partial<Annotation>): Annotation => ({
  id: 'a1',
  start: 0,
  end: 1000,
  direction: 'left',
  note: '',
  ...over,
});

describe('方向翻转', () => {
  it('flipDirection 左右互换', () => {
    expect(flipDirection('left')).toBe('right');
    expect(flipDirection('right')).toBe('left');
  });

  it('effectiveDirection 仅在画面翻转显示时翻转', () => {
    expect(effectiveDirection('left', false)).toBe('left');
    expect(effectiveDirection('left', true)).toBe('right');
    expect(effectiveDirection('right', true)).toBe('left');
  });
});

describe('activeAnnotations 边界（含起点、不含终点）', () => {
  const list = [ann({ start: 1000, end: 2000 })];
  it('起点含、终点不含', () => {
    expect(activeAnnotations(list, 999)).toHaveLength(0);
    expect(activeAnnotations(list, 1000)).toHaveLength(1);
    expect(activeAnnotations(list, 1999)).toHaveLength(1);
    expect(activeAnnotations(list, 2000)).toHaveLength(0);
  });
});

describe('hintsAt：方向提示随画面翻转、横跨两段按各段显示', () => {
  const list = [ann({ id: 'wave', start: 0, end: 1000, direction: 'left', note: '挥手' })];
  const segs = normalizeIntervals([{ start: 0, end: 500 }]);

  it('镜像段内显示翻转后的方向', () => {
    const [h] = hintsAt(list, segs, 250, true);
    expect(h.displayedDirection).toBe('right');
    expect(h.originalDirection).toBe('left');
    expect(h.mirrored).toBe(true);
  });

  it('同一提示在段外部分保持原方向', () => {
    const [h] = hintsAt(list, segs, 750, true);
    expect(h.displayedDirection).toBe('left');
    expect(h.mirrored).toBe(false);
  });

  it('边界帧：499 翻转、500 不翻转', () => {
    expect(hintsAt(list, segs, 499, true)[0].displayedDirection).toBe('right');
    expect(hintsAt(list, segs, 500, true)[0].displayedDirection).toBe('left');
  });

  it('预览开关关闭时不翻转（编辑/核对原片用）', () => {
    expect(hintsAt(list, segs, 250, false)[0].displayedDirection).toBe('left');
  });

  it('更正镜像时段后，原片方向标注照留并立即按新段生效', () => {
    // 标注对象不变，仅镜像段从 [] 改为 [0,1000)
    expect(hintsAt(list, [], 250, true)[0].displayedDirection).toBe('left');
    const corrected = normalizeIntervals([{ start: 0, end: 1000 }]);
    const [h] = hintsAt(list, corrected, 250, true);
    expect(h.displayedDirection).toBe('right');
    expect(list[0].direction).toBe('left'); // 标注本身未被改动
  });

  it('多条同时命中的提示各自独立求值', () => {
    const multi = [
      ann({ id: 'a', start: 0, end: 1000, direction: 'left' }),
      ann({ id: 'b', start: 0, end: 1000, direction: 'right' }),
    ];
    const hints = hintsAt(multi, segs, 250, true);
    expect(hints.map((h) => h.displayedDirection)).toEqual(['right', 'left']);
  });
});
