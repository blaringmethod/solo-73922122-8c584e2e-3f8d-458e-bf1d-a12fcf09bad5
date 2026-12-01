import { normalizeIntervals, type Interval } from './segments';
import { DIRECTIONS, type Annotation, type Direction } from './annotations';

/** 标注工程：镜像时段与方向标注相互独立存储，互不影响。 */
export interface Project {
  version: 1;
  videoName: string | null;
  mirrorSegments: Interval[];
  annotations: Annotation[];
}

export function serializeProject(p: Project): string {
  return JSON.stringify(p, null, 2);
}

function asInt(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.round(v);
}

/**
 * 解析标注文件。整体结构非法时抛错；单条记录非法时跳过该条，
 * 毫秒值一律取整，镜像段做规范化合并，方向标注按原样保留。
 */
export function parseProject(json: string): Project {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('标注文件不是合法的 JSON');
  }
  if (typeof raw !== 'object' || raw === null) throw new Error('标注文件格式不正确');
  const obj = raw as Record<string, unknown>;

  const mirrorSegments: Interval[] = [];
  if (Array.isArray(obj.mirrorSegments)) {
    for (const s of obj.mirrorSegments as unknown[]) {
      if (typeof s !== 'object' || s === null) continue;
      const start = asInt((s as Record<string, unknown>).start);
      const end = asInt((s as Record<string, unknown>).end);
      if (start == null || end == null || end <= start) continue;
      mirrorSegments.push({ start, end });
    }
  }

  const annotations: Annotation[] = [];
  if (Array.isArray(obj.annotations)) {
    for (const a of obj.annotations as unknown[]) {
      if (typeof a !== 'object' || a === null) continue;
      const r = a as Record<string, unknown>;
      const start = asInt(r.start);
      const end = asInt(r.end);
      const direction = r.direction;
      if (start == null || end == null || end <= start) continue;
      if (typeof direction !== 'string' || !DIRECTIONS.includes(direction as Direction)) continue;
      annotations.push({
        id: typeof r.id === 'string' && r.id ? r.id : newId(),
        start,
        end,
        direction: direction as Direction,
        note: typeof r.note === 'string' ? r.note : '',
      });
    }
  }

  return {
    version: 1,
    videoName: typeof obj.videoName === 'string' ? obj.videoName : null,
    mirrorSegments: normalizeIntervals(mirrorSegments),
    annotations: annotations.sort((x, y) => x.start - y.start || x.end - y.end),
  };
}

let counter = 0;
export function newId(): string {
  counter += 1;
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `a${Date.now().toString(36)}${counter.toString(36)}${rand}`;
}
