import { describe, expect, it } from 'vitest';
import { parseProject, serializeProject, type Project } from './project';

const sample: Project = {
  version: 1,
  videoName: 'demo.mp4',
  mirrorSegments: [
    { start: 4000, end: 8000 },
    { start: 12000, end: 12500 },
  ],
  annotations: [
    { id: 'a1', start: 3500, end: 9000, direction: 'left', note: '挥手' },
    { id: 'a2', start: 12000, end: 13000, direction: 'right', note: '' },
  ],
};

describe('标注工程序列化', () => {
  it('导出后可完整导入（往返一致）', () => {
    const parsed = parseProject(serializeProject(sample));
    expect(parsed).toEqual(sample);
  });

  it('非法 JSON 与错误结构抛错', () => {
    expect(() => parseProject('not json')).toThrow();
    expect(() => parseProject('123')).toThrow();
    expect(() => parseProject('null')).toThrow();
  });

  it('毫秒取整、丢弃非法记录、镜像段规范化合并', () => {
    const parsed = parseProject(
      JSON.stringify({
        mirrorSegments: [
          { start: 4000.4, end: 8000.6 },
          { start: 7000, end: 9000 }, // 与上一段重叠 → 合并
          { start: 100, end: 100 }, // 空 → 丢弃
          { start: 'x', end: 5 }, // 非数字 → 丢弃
        ],
        annotations: [
          { id: 'ok', start: 0.4, end: 1000.6, direction: 'left', note: 'a' },
          { start: 0, end: 10, direction: 'up' }, // 方向非法 → 丢弃
          { start: 50, end: 40, direction: 'left' }, // 终点不大于起点 → 丢弃
        ],
      }),
    );
    expect(parsed.mirrorSegments).toEqual([{ start: 4000, end: 9000 }]);
    expect(parsed.annotations).toHaveLength(1);
    expect(parsed.annotations[0]).toMatchObject({ start: 0, end: 1001, direction: 'left', note: 'a' });
    expect(parsed.annotations[0].id).toBe('ok');
  });

  it('缺失 id / note 的标注自动补全', () => {
    const parsed = parseProject(
      JSON.stringify({ annotations: [{ start: 0, end: 100, direction: 'right' }] }),
    );
    expect(parsed.annotations[0].id).toBeTruthy();
    expect(parsed.annotations[0].note).toBe('');
  });

  it('镜像时段与方向标注相互独立：改镜像段不动标注', () => {
    const parsed = parseProject(serializeProject(sample));
    const before = structuredClone(parsed.annotations);
    // 模拟“更正镜像时段”：重新规范化另一组镜像段
    const corrected = parseProject(
      serializeProject({ ...parsed, mirrorSegments: [{ start: 0, end: 5000 }] }),
    );
    expect(corrected.mirrorSegments).toEqual([{ start: 0, end: 5000 }]);
    expect(corrected.annotations).toEqual(before); // 标注照留
  });
});
