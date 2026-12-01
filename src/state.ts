import { normalizeIntervals, type Interval } from './lib/segments';
import type { Annotation } from './lib/annotations';
import { newId, parseProject, serializeProject, type Project } from './lib/project';
import { Persister, type SaveStatusInfo } from './persist';

export interface AppState {
  /** 当前打开的视频文件名（仅用于提示与导出命名） */
  videoName: string | null;
  /** 视频时长（毫秒），未加载视频时为 null */
  durationMs: number | null;
  /** 原片中被镜像的时段（整数毫秒，[start, end)） */
  mirrorSegments: Interval[];
  /** 方向标注（相对原片画面），与镜像时段独立存储 */
  annotations: Annotation[];
  /** 跟练预览开关：开启时镜像段画面翻回、方向提示随画面翻转 */
  flipEnabled: boolean;
  /** 最后一帧被接受并显示的原片时刻（毫秒），画面与提示都以它为准 */
  displayedMs: number;
}

export const state: AppState = {
  videoName: null,
  durationMs: null,
  mirrorSegments: [],
  annotations: [],
  flipEnabled: true,
  displayedMs: 0,
};

/* ---- 持久化装配：单条改动增量写入，导入后台整批提交 ---- */

let persister: Persister | null = null;

/**
 * 初始化本地暂存：读出最近一次完整保存的工程装入状态。
 * 优先 IndexedDB（逐条增量写入）；不可用时退回原 localStorage 整份暂存，
 * 旧版暂存数据仍可恢复并自动迁移。
 */
export async function initStatePersistence(onStatus: (info: SaveStatusInfo) => void): Promise<void> {
  persister = new Persister({
    applyLoaded(p) {
      state.videoName = p.meta.videoName;
      state.mirrorSegments = normalizeIntervals(p.meta.mirrorSegments);
      state.annotations = [...p.annotations];
    },
    snapshot: () => ({
      meta: { videoName: state.videoName, mirrorSegments: state.mirrorSegments },
      annotations: state.annotations,
    }),
    onStatus,
  });
  await persister.init();
}

/** 保存失败后重试（改动一直保留在内存与脏标记中）。 */
export function retrySave(): void {
  persister?.retry();
}

/** 等待当前一轮保存排空（测试与调试钩子用）。 */
export function whenSavesIdle(): Promise<void> {
  return persister?.whenIdle() ?? Promise.resolve();
}

/** 测试钩子：让接下来 n 次保存失败。 */
export function debugFailNextSaves(n: number): void {
  persister?.debugFailNextWrites(n);
}

/** 测试钩子：每个导入分块写入后额外延迟 ms 毫秒。 */
export function debugSetImportChunkDelay(ms: number): void {
  persister?.debugSetChunkDelay(ms);
}

/* ---- 镜像时段：修改不影响方向标注 ---- */

export function setMirrorSegments(list: readonly Interval[]): void {
  state.mirrorSegments = normalizeIntervals(list);
  persister?.markMetaDirty();
}

export function addMirrorSegment(iv: Interval): void {
  setMirrorSegments([...state.mirrorSegments, iv]);
}

export function removeMirrorSegment(index: number): void {
  setMirrorSegments(state.mirrorSegments.filter((_, i) => i !== index));
}

/* ---- 方向标注：单条增删改只写对应记录 ---- */

function sortAnnotations(list: Annotation[]): Annotation[] {
  return [...list].sort((a, b) => a.start - b.start || a.end - b.end);
}

export function addAnnotation(input: Omit<Annotation, 'id'>): Annotation {
  const a: Annotation = { ...input, id: newId() };
  state.annotations = sortAnnotations([...state.annotations, a]);
  persister?.markAnnotationUpsert(a.id);
  return a;
}

export function updateAnnotation(id: string, patch: Partial<Omit<Annotation, 'id'>>): void {
  state.annotations = sortAnnotations(
    state.annotations.map((a) => (a.id === id ? { ...a, ...patch, id: a.id } : a)),
  );
  persister?.markAnnotationUpsert(id);
}

export function removeAnnotation(id: string): void {
  state.annotations = state.annotations.filter((a) => a.id !== id);
  persister?.markAnnotationDeleted(id);
}

/** 打开视频文件后记录文件名（随元信息保存）。 */
export function setVideoName(name: string | null): void {
  state.videoName = name;
  persister?.markMetaDirty();
}

/* ---- 导入导出（JSON 格式不变） ---- */

function toProject(): Project {
  return {
    version: 1,
    videoName: state.videoName,
    mirrorSegments: state.mirrorSegments,
    annotations: state.annotations,
  };
}

export function exportProjectJson(): string {
  return serializeProject(toProject());
}

/**
 * 导入标注文件，整体替换当前镜像时段与方向标注。
 * 状态立即生效（可照常播放、继续编辑）；整批写入在后台进行，
 * 全部写完后一次性提交为“最近一次完整保存”。
 */
export function importProjectJson(json: string): void {
  const p = parseProject(json);
  state.videoName = p.videoName;
  state.mirrorSegments = p.mirrorSegments;
  state.annotations = p.annotations;
  persister?.startImport();
}
