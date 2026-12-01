import type { Annotation } from './lib/annotations';
import { parseProject, serializeProject, type Project } from './lib/project';
import { ProjectStore, type ProjectMeta } from './lib/store';

/**
 * 持久化协调器（同一标签页内的自动暂存）。
 *
 * - 单条方向标注的增删改只写对应记录，不再整体序列化工程；
 * - 所有写入经过同一个有序队列，逐条落库，批与批之间让出主线程，
 *   导入的整批写入在后台进行，不影响播放与继续编辑；
 * - 导入先写暂存区、全部写完后一次性提交：刷新永远打开最近一次
 *   完整保存的工程，中断的导入不会混入；
 * - 批量写入执行时才读取当前状态，较早发起的整批写入不会覆盖
 *   后来已提示保存成功的编辑；
 * - 任何一笔写入失败都进入“保存失败”：改动留在内存与脏标记中，
 *   可重试直到写成功。
 */

/** 保存状态：待保存 / 已保存 / 保存失败 */
export type SaveStatus = 'pending' | 'saved' | 'error';

export interface SaveStatusInfo {
  status: SaveStatus;
  /** 待写入的条目数（单条改动 + 后台导入剩余） */
  pendingCount: number;
  /** 失败原因（status 为 error 时） */
  errorMessage: string | null;
}

export interface PersistSnapshot {
  meta: ProjectMeta;
  annotations: readonly Annotation[];
}

export interface PersistDeps {
  /** 把读到的工程装入应用状态（不触发保存） */
  applyLoaded(p: PersistSnapshot): void;
  /** 读取当前应用状态快照（后台写入以执行时的当前状态为准） */
  snapshot(): PersistSnapshot;
  /** 保存状态变化回调 */
  onStatus(info: SaveStatusInfo): void;
}

/** 底层存储适配器：IndexedDB 双缓冲，或 localStorage 兜底（导出以便测试）。 */
export interface PersistAdapter {
  loadCommitted(): Promise<PersistSnapshot | null>;
  /** 丢弃暂存区残留（中断的导入） */
  discardStaging(): Promise<void>;
  /** 开始导入：后续写入进入暂存区 */
  beginImport(): Promise<void>;
  putAnnotation(a: Annotation): Promise<void>;
  deleteAnnotation(id: string): Promise<void>;
  putAnnotationChunk(list: readonly Annotation[]): Promise<void>;
  putMeta(meta: ProjectMeta): Promise<void>;
  /** 导入提交：暂存区内容原子地成为“最近一次完整保存” */
  commitImport(meta: ProjectMeta): Promise<void>;
}

const LEGACY_KEY = 'sign-mirror-preview.project.v1';
const STAGING_KEY = `${LEGACY_KEY}.staging`;
const IMPORT_CHUNK = 200;

/** localStorage 兜底：IndexedDB 不可用时保持原有整份暂存行为，导入用第二个键保证原子性。 */
class LocalStorageAdapter implements PersistAdapter {
  private importing = false;

  constructor(private getSnapshot: () => PersistSnapshot) {}

  private serialize(snap: PersistSnapshot): string {
    const project: Project = {
      version: 1,
      videoName: snap.meta.videoName,
      mirrorSegments: snap.meta.mirrorSegments,
      annotations: [...snap.annotations],
    };
    return serializeProject(project);
  }

  private writeCurrent(): void {
    localStorage.setItem(this.importing ? STAGING_KEY : LEGACY_KEY, this.serialize(this.getSnapshot()));
  }

  async loadCommitted(): Promise<PersistSnapshot | null> {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const p = parseProject(raw);
    return {
      meta: { videoName: p.videoName, mirrorSegments: p.mirrorSegments },
      annotations: p.annotations,
    };
  }

  async discardStaging(): Promise<void> {
    localStorage.removeItem(STAGING_KEY);
  }

  async beginImport(): Promise<void> {
    this.importing = true;
    localStorage.removeItem(STAGING_KEY);
  }

  async putAnnotation(): Promise<void> {
    this.writeCurrent();
  }

  async deleteAnnotation(): Promise<void> {
    this.writeCurrent();
  }

  async putAnnotationChunk(): Promise<void> {
    this.writeCurrent();
  }

  async putMeta(): Promise<void> {
    this.writeCurrent();
  }

  async commitImport(): Promise<void> {
    const snap = this.getSnapshot();
    localStorage.setItem(LEGACY_KEY, this.serialize(snap));
    localStorage.removeItem(STAGING_KEY);
    this.importing = false;
  }
}

type ImportPhase = 'begin' | 'write' | 'sweep' | 'commit';

interface ImportJob {
  /** 导入发起时的标注 id 清单（之后新增的单条由脏标记补充写入） */
  ids: string[];
  next: number;
  phase: ImportPhase;
  /** 已由分块写入暂存区的 id（收尾补漏用） */
  written: Set<string>;
}

export class Persister {
  private deps: PersistDeps;
  private adapter: PersistAdapter | null = null;

  private dirtyUpserts = new Set<string>();
  private dirtyDeletes = new Set<string>();
  private metaDirty = false;
  private importJob: ImportJob | null = null;

  private status: SaveStatus = 'saved';
  private errorMessage: string | null = null;
  private flushing = false;
  private idleWaiters: Array<() => void> = [];

  /** 已提交工程是否已有元信息记录（没有时首个写入前要先建立，否则刷新后读不到） */
  private metaInitialized = false;

  /** 旧版 localStorage 暂存迁移成功后，删除旧键 */
  private clearLegacyOnCommit = false;

  /** 测试钩子：接下来 N 次写入直接失败（验证失败重试与刷新恢复） */
  private debugFailRemaining = 0;

  /** 测试钩子：每个导入分块写入后额外延迟（验证导入期间的并发编辑） */
  private debugChunkDelayMs = 0;

  constructor(deps: PersistDeps) {
    this.deps = deps;
  }

  /** 初始化：优先 IndexedDB；不可用时退回 localStorage 整份暂存。 */
  async init(): Promise<void> {
    try {
      const store = await ProjectStore.open();
      this.adapter = store;
      const committed = await store.loadCommitted();
      if (committed) {
        this.metaInitialized = true;
        this.deps.applyLoaded(committed);
      } else {
        // 旧版浏览器暂存仍可恢复：读出来装进状态，后台迁入 IndexedDB
        const legacy = readLegacySnapshot();
        if (legacy) {
          this.deps.applyLoaded(legacy);
          this.clearLegacyOnCommit = true;
          this.startImport();
        }
      }
      // 丢弃上次中断的导入残留，已存工程不受影响
      await store.discardStaging();
      this.kick();
      this.emit();
      return;
    } catch {
      /* IndexedDB 不可用，落到 localStorage */
    }

    try {
      localStorage.setItem('__probe__', '1');
      localStorage.removeItem('__probe__');
      this.adapter = new LocalStorageAdapter(() => this.deps.snapshot());
      const committed = await this.adapter.loadCommitted();
      if (committed) {
        this.metaInitialized = true;
        this.deps.applyLoaded(committed);
      }
      await this.adapter.discardStaging();
      this.kick();
      this.emit();
    } catch {
      this.adapter = null;
      this.status = 'error';
      this.errorMessage = '浏览器本地存储不可用，改动不会被保存';
      this.emit();
    }
  }

  /** 测试专用：直接注入适配器与已提交内容，跳过真实存储初始化。 */
  initWithAdapter(adapter: PersistAdapter, loaded: PersistSnapshot | null): void {
    this.adapter = adapter;
    this.metaInitialized = loaded !== null;
    if (loaded) this.deps.applyLoaded(loaded);
    this.emit();
  }

  /* ---- 应用状态变更入口（均由 state.ts 调用） ---- */

  markAnnotationUpsert(id: string): void {
    this.dirtyDeletes.delete(id);
    this.dirtyUpserts.add(id);
    this.markPending();
  }

  markAnnotationDeleted(id: string): void {
    this.dirtyUpserts.delete(id);
    this.dirtyDeletes.add(id);
    this.markPending();
  }

  markMetaDirty(): void {
    this.metaDirty = true;
    this.markPending();
  }

  /** 导入：状态已整体替换，后台把当前工程整批写入暂存区并提交。 */
  startImport(): void {
    const ids = this.deps.snapshot().annotations.map((a) => a.id);
    this.importJob = { ids, next: 0, phase: 'begin', written: new Set() };
    this.markPending();
  }

  /** 保存失败后重试：脏标记全部保留，重新走一遍写入队列。 */
  retry(): void {
    if (this.status !== 'error') return;
    this.status = 'pending';
    this.errorMessage = null;
    this.emit();
    this.kick();
  }

  /** 等待当前一轮写入队列排空（无论成功或失败都会返回）。 */
  whenIdle(): Promise<void> {
    if (!this.flushing) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  get statusInfo(): SaveStatusInfo {
    return { status: this.status, pendingCount: this.pendingCount(), errorMessage: this.errorMessage };
  }

  /** 测试钩子：让接下来 n 次写入失败。 */
  debugFailNextWrites(n: number): void {
    this.debugFailRemaining = n;
  }

  /** 测试钩子：每个导入分块写入后额外延迟 ms 毫秒。 */
  debugSetChunkDelay(ms: number): void {
    this.debugChunkDelayMs = ms;
  }

  /* ---- 写入队列 ---- */

  private markPending(): void {
    this.status = 'pending';
    this.emit();
    this.kick();
  }

  private pendingCount(): number {
    let n = this.dirtyUpserts.size + this.dirtyDeletes.size + (this.metaDirty ? 1 : 0);
    if (this.importJob) n += this.importJob.ids.length - this.importJob.next;
    return n;
  }

  private hasPendingWork(): boolean {
    return (
      this.dirtyUpserts.size > 0 ||
      this.dirtyDeletes.size > 0 ||
      this.metaDirty ||
      this.importJob !== null
    );
  }

  private emit(): void {
    this.deps.onStatus(this.statusInfo);
  }

  private kick(): void {
    void this.flushLoop();
  }

  private async flushLoop(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.adapter) {
        const unit = this.pickUnit();
        if (!unit) break;
        try {
          if (this.debugFailRemaining > 0) {
            this.debugFailRemaining -= 1;
            throw new Error('保存失败（测试注入）');
          }
          await unit();
        } catch (err) {
          // 失败：脏标记原样保留，等待重试；内存中的改动不受影响
          this.status = 'error';
          this.errorMessage = err instanceof Error ? err.message : String(err);
          this.emit();
          return;
        }
        this.status = 'pending';
        this.emit();
        // 每一块之间让出主线程，导入期间播放与编辑保持流畅
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (this.adapter && !this.hasPendingWork()) {
        this.status = 'saved';
        this.errorMessage = null;
      }
      this.emit();
    } finally {
      this.flushing = false;
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }

  /**
   * 选取下一个写入单元。优先级：导入准备 → 元信息 → 单条删除 → 单条写入
   * → 导入分块 → 导入收尾 → 导入提交。单条改动永远先于批量与提交执行，
   * 且每个单元执行时才读取当前状态，保证后发生的编辑不被较早的批写覆盖。
   */
  private pickUnit(): (() => Promise<void>) | null {
    const adapter = this.adapter;
    if (!adapter) return null;
    const job = this.importJob;

    if (job && job.phase === 'begin') {
      return async () => {
        await adapter.beginImport();
        if (this.importJob === job) job.phase = 'write';
      };
    }

    if ((this.metaDirty || !this.metaInitialized) && !job) {
      // 首个写入前必须先建立元信息记录（含已提交槽位指针），
      // 否则逐条写入的标注在刷新后无从归属
      return async () => {
        const snap = this.deps.snapshot().meta;
        await adapter.putMeta(snap);
        this.metaInitialized = true;
        const now = this.deps.snapshot().meta;
        // 写入期间又被修改过则保留脏标记，再写一轮
        if (now.videoName === snap.videoName && now.mirrorSegments === snap.mirrorSegments) {
          this.metaDirty = false;
        }
      };
    }

    const delId = firstOf(this.dirtyDeletes);
    if (delId != null) {
      return async () => {
        await adapter.deleteAnnotation(delId);
        this.dirtyDeletes.delete(delId);
      };
    }

    const upId = firstOf(this.dirtyUpserts);
    if (upId != null) {
      return async () => {
        const cur = this.deps.snapshot().annotations.find((a) => a.id === upId);
        if (!cur) {
          // 写入前已被删除：转为删除
          await adapter.deleteAnnotation(upId);
          this.dirtyUpserts.delete(upId);
          return;
        }
        await adapter.putAnnotation(cur);
        const now = this.deps.snapshot().annotations.find((a) => a.id === upId);
        // 状态不可变更新：引用相同说明写入期间没有新的编辑
        if (now === cur || now === undefined) this.dirtyUpserts.delete(upId);
      };
    }

    if (job && job.phase === 'write') {
      return async () => {
        const byId = new Map(this.deps.snapshot().annotations.map((a) => [a.id, a]));
        const end = Math.min(job.next + IMPORT_CHUNK, job.ids.length);
        const chunk: Annotation[] = [];
        for (let i = job.next; i < end; i++) {
          // 执行时才取当前内容：导入期间的编辑随块写入最新值；已删除的跳过
          const cur = byId.get(job.ids[i]);
          if (cur) chunk.push(cur);
        }
        await adapter.putAnnotationChunk(chunk);
        if (this.debugChunkDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.debugChunkDelayMs));
        }
        for (const a of chunk) job.written.add(a.id);
        job.next = end;
        if (job.next >= job.ids.length) job.phase = 'sweep';
      };
    }

    if (job && job.phase === 'sweep') {
      // 收尾补漏：导入开始后新增/变化但未被分块写入的标注，补进脏标记，
      // 由单条写入（优先于提交）写进暂存区
      return async () => {
        for (const a of this.deps.snapshot().annotations) {
          if (!job.written.has(a.id)) this.dirtyUpserts.add(a.id);
        }
        job.phase = 'commit';
      };
    }

    if (job && job.phase === 'commit') {
      return async () => {
        const snap = this.deps.snapshot().meta;
        await adapter.commitImport(snap);
        this.metaInitialized = true;
        if (this.importJob === job) this.importJob = null;
        const now = this.deps.snapshot().meta;
        if (now.videoName === snap.videoName && now.mirrorSegments === snap.mirrorSegments) {
          this.metaDirty = false;
        }
        this.afterCommit();
      };
    }

    return null;
  }

  /** 提交成功后：后台清理旧槽位；旧版暂存迁移完成则删除旧键。 */
  private afterCommit(): void {
    if (this.clearLegacyOnCommit) {
      this.clearLegacyOnCommit = false;
      try {
        localStorage.removeItem(LEGACY_KEY);
      } catch {
        /* 忽略 */
      }
    }
    this.adapter?.discardStaging().catch(() => {
      /* 清理失败无碍：下次启动或导入时再清 */
    });
  }
}

function firstOf(set: Set<string>): string | null {
  const it = set.values().next();
  return it.done ? null : it.value;
}

function readLegacySnapshot(): PersistSnapshot | null {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const p = parseProject(raw);
    return {
      meta: { videoName: p.videoName, mirrorSegments: p.mirrorSegments },
      annotations: p.annotations,
    };
  } catch {
    return null;
  }
}
