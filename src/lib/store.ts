import type { Annotation } from './annotations';
import type { Interval } from './segments';

/**
 * IndexedDB 双缓冲工程存储。
 *
 * 方向标注逐条独立存储（keyPath = id）：单条新增/修改/删除只写对应记录，
 * 无需扫描或序列化整份工程。镜像时段数量少，随元信息存为一条记录。
 *
 * 两个标注槽位（a / b）互为缓冲：元信息记录指向的槽位是“最近一次完整保存”
 * 的工程；导入时整批后台写入另一个（暂存）槽位，全部写完后翻转元信息指针
 * 一次性提交。导入中断时暂存槽位被整体丢弃，未写完的标注不会混入此前存好
 * 的工程；刷新时永远只读已提交槽位。
 */

export interface ProjectMeta {
  videoName: string | null;
  mirrorSegments: Interval[];
}

interface MetaRecord extends ProjectMeta {
  active: Slot;
}

type Slot = 'a' | 'b';

const DB_NAME = 'sign-mirror-preview';
const DB_VERSION = 1;
const META_STORE = 'meta';
const META_KEY = 'project';
const SLOT_STORE: Record<Slot, string> = {
  a: 'annotations_a',
  b: 'annotations_b',
};

function other(slot: Slot): Slot {
  return slot === 'a' ? 'b' : 'a';
}

function reqAsPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 请求失败'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
  });
}

export class ProjectStore {
  private db: IDBDatabase;
  /** 已提交（最近一次完整保存）工程所在槽位 */
  private committedSlot: Slot = 'a';
  /** 导入进行时的暂存槽位；非导入期间为 null */
  private stagingSlot: Slot | null = null;

  private constructor(db: IDBDatabase) {
    this.db = db;
  }

  static open(): Promise<ProjectStore> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore(META_STORE);
        db.createObjectStore(SLOT_STORE.a, { keyPath: 'id' });
        db.createObjectStore(SLOT_STORE.b, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(new ProjectStore(req.result));
      req.onerror = () => reject(req.error ?? new Error('无法打开 IndexedDB'));
      req.onblocked = () => reject(new Error('IndexedDB 被其他页面占用'));
    });
  }

  /** 当前写入目标槽位：导入期间为暂存槽位，否则为已提交槽位。 */
  private targetSlot(): Slot {
    return this.stagingSlot ?? this.committedSlot;
  }

  private async readMetaRecord(): Promise<MetaRecord | null> {
    const tx = this.db.transaction(META_STORE, 'readonly');
    const rec: unknown = await reqAsPromise(tx.objectStore(META_STORE).get(META_KEY));
    if (typeof rec !== 'object' || rec === null) return null;
    const r = rec as Record<string, unknown>;
    if (r.active !== 'a' && r.active !== 'b') return null;
    if (!Array.isArray(r.mirrorSegments)) return null;
    return {
      videoName: typeof r.videoName === 'string' ? r.videoName : null,
      mirrorSegments: r.mirrorSegments as Interval[],
      active: r.active,
    };
  }

  /** 读取最近一次完整保存的工程；从未保存过时返回 null。 */
  async loadCommitted(): Promise<{ meta: ProjectMeta; annotations: Annotation[] } | null> {
    const meta = await this.readMetaRecord();
    if (!meta) return null;
    this.committedSlot = meta.active;
    const store = SLOT_STORE[meta.active];
    const tx = this.db.transaction(store, 'readonly');
    const annotations = (await reqAsPromise(tx.objectStore(store).getAll())) as Annotation[];
    annotations.sort((x, y) => x.start - y.start || x.end - y.end);
    return {
      meta: { videoName: meta.videoName, mirrorSegments: meta.mirrorSegments },
      annotations,
    };
  }

  /** 丢弃非提交槽位中的残留（中断的导入），启动时与导入提交后调用。 */
  async discardStaging(): Promise<void> {
    await this.clearSlot(other(this.committedSlot));
  }

  /** 开始一次导入：暂存槽位指向另一个槽位并清空，后续写入全部进入暂存槽位。 */
  async beginImport(): Promise<void> {
    this.stagingSlot = other(this.committedSlot);
    await this.clearSlot(this.stagingSlot);
  }

  /**
   * 提交导入：元信息指针翻转到暂存槽位。
   * 只是单条记录写入，原子生效；此前的整批写入要么全部可见、要么全部不可见。
   */
  async commitImport(meta: ProjectMeta): Promise<void> {
    if (this.stagingSlot === null) throw new Error('没有进行中的导入');
    await this.writeMetaRecord({ ...meta, active: this.stagingSlot });
    this.committedSlot = this.stagingSlot;
    this.stagingSlot = null;
  }

  /** 单条方向标注的新增/修改：只写这一条记录。 */
  async putAnnotation(a: Annotation): Promise<void> {
    const store = SLOT_STORE[this.targetSlot()];
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).put(a);
    await txDone(tx);
  }

  /** 单条方向标注的删除。 */
  async deleteAnnotation(id: string): Promise<void> {
    const store = SLOT_STORE[this.targetSlot()];
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    await txDone(tx);
  }

  /** 导入的后台分块写入：一块一个事务。 */
  async putAnnotationChunk(list: readonly Annotation[]): Promise<void> {
    if (list.length === 0) return;
    const store = SLOT_STORE[this.targetSlot()];
    const tx = this.db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const a of list) os.put(a);
    await txDone(tx);
  }

  /** 非导入期间的元信息保存（镜像时段 / 视频名）。导入期间的元信息随提交一并写入。 */
  async putMeta(meta: ProjectMeta): Promise<void> {
    if (this.stagingSlot !== null) throw new Error('导入期间不能直接保存元信息');
    await this.writeMetaRecord({ ...meta, active: this.committedSlot });
  }

  private async writeMetaRecord(rec: MetaRecord): Promise<void> {
    const tx = this.db.transaction(META_STORE, 'readwrite');
    tx.objectStore(META_STORE).put(rec, META_KEY);
    await txDone(tx);
  }

  private async clearSlot(slot: Slot): Promise<void> {
    const store = SLOT_STORE[slot];
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    await txDone(tx);
  }

  close(): void {
    this.db.close();
  }
}
