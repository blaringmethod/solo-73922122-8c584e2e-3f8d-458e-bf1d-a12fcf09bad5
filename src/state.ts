import { normalizeIntervals, type Interval } from './lib/segments';
import type { Annotation } from './lib/annotations';
import { newId, parseProject, serializeProject, type Project } from './lib/project';

const STORAGE_KEY = 'sign-mirror-preview.project.v1';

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

/* ---- 镜像时段：修改不影响方向标注 ---- */

export function setMirrorSegments(list: readonly Interval[]): void {
  state.mirrorSegments = normalizeIntervals(list);
  persist();
}

export function addMirrorSegment(iv: Interval): void {
  setMirrorSegments([...state.mirrorSegments, iv]);
}

export function removeMirrorSegment(index: number): void {
  setMirrorSegments(state.mirrorSegments.filter((_, i) => i !== index));
}

/* ---- 方向标注 ---- */

function sortAnnotations(list: Annotation[]): Annotation[] {
  return [...list].sort((a, b) => a.start - b.start || a.end - b.end);
}

export function addAnnotation(input: Omit<Annotation, 'id'>): Annotation {
  const a: Annotation = { ...input, id: newId() };
  state.annotations = sortAnnotations([...state.annotations, a]);
  persist();
  return a;
}

export function updateAnnotation(id: string, patch: Partial<Omit<Annotation, 'id'>>): void {
  state.annotations = sortAnnotations(
    state.annotations.map((a) => (a.id === id ? { ...a, ...patch, id: a.id } : a)),
  );
  persist();
}

export function removeAnnotation(id: string): void {
  state.annotations = state.annotations.filter((a) => a.id !== id);
  persist();
}

/* ---- 持久化与导入导出 ---- */

function toProject(): Project {
  return {
    version: 1,
    videoName: state.videoName,
    mirrorSegments: state.mirrorSegments,
    annotations: state.annotations,
  };
}

export function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, serializeProject(toProject()));
  } catch {
    /* 存储不可用时忽略 */
  }
}

export function restore(): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    applyProject(parseProject(raw));
  } catch {
    /* 本地数据损坏时忽略 */
  }
}

export function applyProject(p: Project): void {
  state.videoName = p.videoName;
  state.mirrorSegments = p.mirrorSegments;
  state.annotations = p.annotations;
  persist();
}

export function exportProjectJson(): string {
  return serializeProject(toProject());
}

/** 导入标注文件，整体替换当前镜像时段与方向标注。 */
export function importProjectJson(json: string): void {
  applyProject(parseProject(json));
}
