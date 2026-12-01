import { describe, expect, it } from 'vitest';
import type { Annotation } from './lib/annotations';
import type { ProjectMeta } from './lib/store';
import {
  Persister,
  type PersistAdapter,
  type PersistSnapshot,
  type SaveStatusInfo,
} from './persist';

/* ---------- 测试用内存状态与适配器 ---------- */

function anno(id: string, start: number, note = ''): Annotation {
  return { id, start, end: start + 1000, direction: 'left', note };
}

class FakeState {
  meta: ProjectMeta = { videoName: null, mirrorSegments: [] };
  annotations: Annotation[] = [];
  statuses: SaveStatusInfo[] = [];

  applyLoaded = (p: PersistSnapshot): void => {
    this.meta = p.meta;
    this.annotations = [...p.annotations];
  };

  snapshot = (): PersistSnapshot => ({
    meta: this.meta,
    annotations: this.annotations,
  });

  onStatus = (info: SaveStatusInfo): void => {
    this.statuses.push(info);
  };

  get lastStatus(): SaveStatusInfo {
    return this.statuses[this.statuses.length - 1];
  }

  /** 模拟应用层的单条修改（不可变更新，与 state.ts 一致） */
  editNote(id: string, note: string): void {
    this.annotations = this.annotations.map((a) => (a.id === id ? { ...a, note } : a));
  }

  addAnnotation(a: Annotation): void {
    this.annotations = [...this.annotations, a];
  }

  removeAnnotation(id: string): void {
    this.annotations = this.annotations.filter((a) => a.id !== id);
  }
}

interface WriteRecord {
  op: 'put' | 'delete' | 'meta' | 'commit' | 'begin';
  target: 'committed' | 'staging';
  id?: string;
  note?: string;
}

class FakeAdapter implements PersistAdapter {
  committed = new Map<string, Annotation>();
  staging = new Map<string, Annotation>();
  committedMeta: ProjectMeta | null = null;
  importing = false;
  /** 记录级写入日志（分块写入展开为逐条），用于断言先后顺序 */
  log: WriteRecord[] = [];
  /** 分块写入前等待的闸门（测试可用来在导入中途插入编辑） */
  chunkGate: (() => Promise<void>) | null = null;

  private target(): Map<string, Annotation> {
    return this.importing ? this.staging : this.committed;
  }

  private slot(): 'committed' | 'staging' {
    return this.importing ? 'staging' : 'committed';
  }

  async loadCommitted(): Promise<PersistSnapshot | null> {
    if (!this.committedMeta) return null;
    return { meta: this.committedMeta, annotations: [...this.committed.values()] };
  }

  async discardStaging(): Promise<void> {
    this.staging.clear();
  }

  async beginImport(): Promise<void> {
    this.importing = true;
    this.staging.clear();
    this.log.push({ op: 'begin', target: 'staging' });
  }

  async putAnnotation(a: Annotation): Promise<void> {
    this.target().set(a.id, { ...a });
    this.log.push({ op: 'put', target: this.slot(), id: a.id, note: a.note });
  }

  async deleteAnnotation(id: string): Promise<void> {
    this.target().delete(id);
    this.log.push({ op: 'delete', target: this.slot(), id });
  }

  async putAnnotationChunk(list: readonly Annotation[]): Promise<void> {
    if (this.chunkGate) await this.chunkGate();
    for (const a of list) {
      this.target().set(a.id, { ...a });
      this.log.push({ op: 'put', target: this.slot(), id: a.id, note: a.note });
    }
  }

  async putMeta(meta: ProjectMeta): Promise<void> {
    this.committedMeta = meta;
    this.log.push({ op: 'meta', target: 'committed' });
  }

  async commitImport(meta: ProjectMeta): Promise<void> {
    this.committed = new Map(this.staging);
    this.staging.clear();
    this.importing = false;
    this.committedMeta = meta;
    this.log.push({ op: 'commit', target: 'committed' });
  }
}

function setup(count: number): { state: FakeState; adapter: FakeAdapter; persister: Persister } {
  const state = new FakeState();
  const adapter = new FakeAdapter();
  const persister = new Persister({
    applyLoaded: state.applyLoaded,
    snapshot: state.snapshot,
    onStatus: state.onStatus,
  });
  const committed: PersistSnapshot = {
    meta: { videoName: 'old.mp4', mirrorSegments: [] },
    annotations: Array.from({ length: count }, (_, i) => anno(`a${i}`, i * 1000)),
  };
  adapter.committedMeta = committed.meta;
  for (const a of committed.annotations) adapter.committed.set(a.id, a);
  persister.initWithAdapter(adapter, committed);
  return { state, adapter, persister };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe('持久化协调器', () => {
  it('全新工程只加一条标注：先建立元信息记录，刷新后能读回', async () => {
    const state = new FakeState();
    const adapter = new FakeAdapter();
    const persister = new Persister({
      applyLoaded: state.applyLoaded,
      snapshot: state.snapshot,
      onStatus: state.onStatus,
    });
    persister.initWithAdapter(adapter, null); // 从未保存过

    state.addAnnotation(anno('first', 1000, '第一条'));
    persister.markAnnotationUpsert('first');
    await persister.whenIdle();

    // 元信息记录先于单条写入建立（含已提交槽位指针）
    expect(adapter.log[0]).toEqual({ op: 'meta', target: 'committed' });
    expect(adapter.log[1]).toEqual({ op: 'put', target: 'committed', id: 'first', note: '第一条' });
    // 模拟刷新：重新加载已提交内容
    const loaded = await adapter.loadCommitted();
    expect(loaded?.annotations.map((a) => a.id)).toEqual(['first']);
    expect(state.lastStatus.status).toBe('saved');
  });

  it('单条新增只写这一条记录，不触碰整份工程', async () => {
    const { state, adapter, persister } = setup(100);
    adapter.log.length = 0;

    state.addAnnotation(anno('new1', 500));
    persister.markAnnotationUpsert('new1');
    await persister.whenIdle();

    expect(adapter.log).toEqual([{ op: 'put', target: 'committed', id: 'new1', note: '' }]);
    expect(adapter.committed.size).toBe(101);
    expect(state.lastStatus.status).toBe('saved');
  });

  it('单条修改与删除只写对应记录', async () => {
    const { state, adapter, persister } = setup(50);
    adapter.log.length = 0;

    state.editNote('a7', '新说明');
    persister.markAnnotationUpsert('a7');
    state.removeAnnotation('a9');
    persister.markAnnotationDeleted('a9');
    await persister.whenIdle();

    expect(adapter.log).toEqual([
      { op: 'put', target: 'committed', id: 'a7', note: '新说明' },
      { op: 'delete', target: 'committed', id: 'a9' },
    ]);
    expect(adapter.committed.get('a7')?.note).toBe('新说明');
    expect(adapter.committed.has('a9')).toBe(false);
  });

  it('较早发起的整批写入不会覆盖后来已保存的编辑', async () => {
    const { state, adapter, persister } = setup(10);
    // 导入整体替换为另一批标注
    state.annotations = Array.from({ length: 10 }, (_, i) => anno(`n${i}`, i * 1000));
    state.meta = { videoName: 'new.mp4', mirrorSegments: [] };

    // 第一块写入卡在闸门里：批写内容已在途中（旧值），但尚未落库
    let release: () => void = () => {};
    let gateUsed = false;
    adapter.chunkGate = () => {
      if (gateUsed) return Promise.resolve();
      gateUsed = true;
      return new Promise<void>((r) => {
        release = r;
      });
    };

    persister.startImport();
    await sleep(20); // 等批写进入闸门

    // 批写仍在途中，老师改了一条说明并提示保存成功
    state.editNote('n3', '批写期间的编辑');
    persister.markAnnotationUpsert('n3');

    release(); // 放行较早发起的批写
    await persister.whenIdle();

    expect(state.lastStatus.status).toBe('saved');
    // 提交后的工程里，编辑保持最新值
    expect(adapter.committed.get('n3')?.note).toBe('批写期间的编辑');
    expect(adapter.committed.size).toBe(10);
    // 记录级日志：最后一次写 n3 的是编辑后的内容，之后没有旧值覆盖
    const n3Writes = adapter.log.filter((r) => r.id === 'n3');
    expect(n3Writes.length).toBeGreaterThan(0);
    expect(n3Writes[n3Writes.length - 1].note).toBe('批写期间的编辑');
  });

  it('导入期间新增与删除的单条也进入暂存区，提交后一致', async () => {
    const { state, adapter, persister } = setup(3);
    state.annotations = [anno('n1', 1000), anno('n2', 2000), anno('n3', 3000)];
    persister.startImport();
    // 导入刚开始（暂存区尚未清空），立刻增删改
    state.addAnnotation(anno('extra', 4000));
    persister.markAnnotationUpsert('extra');
    state.removeAnnotation('n2');
    persister.markAnnotationDeleted('n2');
    state.editNote('n1', '改');
    persister.markAnnotationUpsert('n1');
    await persister.whenIdle();

    expect(state.lastStatus.status).toBe('saved');
    expect([...adapter.committed.keys()].sort()).toEqual(['extra', 'n1', 'n3']);
    expect(adapter.committed.get('n1')?.note).toBe('改');
  });

  it('保存失败：状态转为保存失败，改动保留，重试后成功', async () => {
    const { state, adapter, persister } = setup(5);

    state.editNote('a2', '会失败一次的编辑');
    persister.debugFailNextWrites(1);
    persister.markAnnotationUpsert('a2');
    await persister.whenIdle();

    expect(state.lastStatus.status).toBe('error');
    expect(state.lastStatus.errorMessage).toBeTruthy();
    // 改动留在内存中，未写入
    expect(adapter.committed.get('a2')?.note).toBe('');
    expect(state.annotations.find((a) => a.id === 'a2')?.note).toBe('会失败一次的编辑');

    persister.retry();
    await persister.whenIdle();
    expect(state.lastStatus.status).toBe('saved');
    expect(adapter.committed.get('a2')?.note).toBe('会失败一次的编辑');
  });

  it('导入中断：暂存区被丢弃，最近一次完整保存的工程原样保留', async () => {
    const { state, adapter, persister } = setup(4);
    state.annotations = Array.from({ length: 500 }, (_, i) => anno(`n${i}`, i * 1000));
    state.meta = { videoName: 'big.mp4', mirrorSegments: [] };

    // 批写卡在中途，模拟页面被刷新（不再放行）
    let release: () => void = () => {};
    adapter.chunkGate = () =>
      new Promise<void>((r) => {
        release = r;
      });
    persister.startImport();
    await sleep(20);

    // 重新打开：适配器里已提交的内容原样可读
    const reopened = new FakeState();
    const persister2 = new Persister({
      applyLoaded: reopened.applyLoaded,
      snapshot: reopened.snapshot,
      onStatus: reopened.onStatus,
    });
    persister2.initWithAdapter(adapter, await adapter.loadCommitted());
    await adapter.discardStaging();
    release();

    expect(reopened.meta.videoName).toBe('old.mp4');
    expect(reopened.annotations.map((a) => a.id)).toEqual(['a0', 'a1', 'a2', 'a3']);
    expect(adapter.staging.size).toBe(0);
  });

  it('导入期间的元信息修改随提交一并生效，不提前写入已提交工程', async () => {
    const { state, adapter, persister } = setup(2);
    state.annotations = [anno('n1', 1000)];
    persister.startImport();
    state.meta = { videoName: 'v.mp4', mirrorSegments: [{ start: 10, end: 20 }] };
    persister.markMetaDirty();
    await persister.whenIdle();

    // 导入期间没有单独的元信息写入，提交一次到位
    expect(adapter.log.filter((r) => r.op === 'meta')).toEqual([]);
    expect(adapter.committedMeta).toEqual({
      videoName: 'v.mp4',
      mirrorSegments: [{ start: 10, end: 20 }],
    });
    expect(state.lastStatus.status).toBe('saved');
  });

  it('状态流转：待保存（带剩余条数）→ 已保存', async () => {
    const { state, persister } = setup(0);
    state.annotations = Array.from({ length: 450 }, (_, i) => anno(`n${i}`, i * 1000));
    persister.startImport();
    expect(state.lastStatus.status).toBe('pending');
    expect(state.lastStatus.pendingCount).toBe(450);
    await persister.whenIdle();
    expect(state.lastStatus.status).toBe('saved');
    expect(state.lastStatus.pendingCount).toBe(0);
  });
});
