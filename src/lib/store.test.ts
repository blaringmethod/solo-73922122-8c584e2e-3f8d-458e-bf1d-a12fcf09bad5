import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Annotation } from './annotations';
import { ProjectStore } from './store';

function anno(id: string, start: number, note = ''): Annotation {
  return { id, start, end: start + 1000, direction: 'left', note };
}

function deleteDb(): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase('sign-mirror-preview');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

describe('IndexedDB 双缓冲工程存储', () => {
  beforeEach(deleteDb);

  it('从未保存过时读回 null', async () => {
    const store = await ProjectStore.open();
    expect(await store.loadCommitted()).toBeNull();
    store.close();
  });

  it('元信息与逐条标注写入后可读回（最近一次完整保存）', async () => {
    const store = await ProjectStore.open();
    await store.putMeta({ videoName: 'a.mp4', mirrorSegments: [{ start: 4, end: 8 }] });
    await store.putAnnotation(anno('a1', 100));
    await store.putAnnotation(anno('a2', 50));
    store.close();

    const reopened = await ProjectStore.open();
    const loaded = await reopened.loadCommitted();
    expect(loaded?.meta).toEqual({ videoName: 'a.mp4', mirrorSegments: [{ start: 4, end: 8 }] });
    // 读回按起点排序
    expect(loaded?.annotations.map((a) => a.id)).toEqual(['a2', 'a1']);
    reopened.close();
  });

  it('单条修改与删除只影响对应记录', async () => {
    const store = await ProjectStore.open();
    await store.putMeta({ videoName: null, mirrorSegments: [] });
    await store.putAnnotation(anno('a1', 100));
    await store.putAnnotation(anno('a2', 200));
    await store.putAnnotation(anno('a3', 300));

    await store.putAnnotation(anno('a2', 200, '改过的说明'));
    await store.deleteAnnotation('a1');

    const loaded = await store.loadCommitted();
    expect(loaded?.annotations.map((a) => a.id)).toEqual(['a2', 'a3']);
    expect(loaded?.annotations[0].note).toBe('改过的说明');
    store.close();
  });

  it('导入未提交时，已存工程不受污染；提交后整体可见', async () => {
    const store = await ProjectStore.open();
    await store.putMeta({ videoName: 'old.mp4', mirrorSegments: [] });
    await store.putAnnotation(anno('old1', 100));

    // 导入开始：整批写入暂存槽位
    await store.beginImport();
    await store.putAnnotationChunk([anno('n1', 1000), anno('n2', 2000)]);
    store.close(); // 模拟导入中断（页面被刷新）

    // 重新打开：仍读到最近一次完整保存的工程
    const interrupted = await ProjectStore.open();
    const kept = await interrupted.loadCommitted();
    expect(kept?.meta.videoName).toBe('old.mp4');
    expect(kept?.annotations.map((a) => a.id)).toEqual(['old1']);
    // 启动时丢弃暂存残留
    await interrupted.discardStaging();
    interrupted.close();

    // 完整导入：写入期间的单条编辑也进暂存槽位，提交后一起可见
    const store2 = await ProjectStore.open();
    await store2.loadCommitted();
    await store2.beginImport();
    await store2.putAnnotationChunk([anno('n1', 1000), anno('n2', 2000)]);
    await store2.putAnnotation(anno('n2', 2000, '导入期间改的'));
    await store2.deleteAnnotation('n1');
    await store2.commitImport({ videoName: 'new.mp4', mirrorSegments: [{ start: 0, end: 5 }] });
    store2.close();

    const after = await ProjectStore.open();
    const loaded = await after.loadCommitted();
    expect(loaded?.meta).toEqual({ videoName: 'new.mp4', mirrorSegments: [{ start: 0, end: 5 }] });
    expect(loaded?.annotations.map((a) => a.id)).toEqual(['n2']);
    expect(loaded?.annotations[0].note).toBe('导入期间改的');
    after.close();
  });

  it('导入期间元信息不能直接写入已提交工程', async () => {
    const store = await ProjectStore.open();
    await store.putMeta({ videoName: null, mirrorSegments: [] });
    await store.beginImport();
    await expect(store.putMeta({ videoName: 'x', mirrorSegments: [] })).rejects.toThrow();
    store.close();
  });

  it('提交后旧槽位可在后台清空，不影响新工程', async () => {
    const store = await ProjectStore.open();
    await store.putMeta({ videoName: null, mirrorSegments: [] });
    await store.putAnnotation(anno('a1', 100));
    await store.beginImport();
    await store.putAnnotationChunk([anno('b1', 200)]);
    await store.commitImport({ videoName: null, mirrorSegments: [] });
    await store.discardStaging();

    const loaded = await store.loadCommitted();
    expect(loaded?.annotations.map((a) => a.id)).toEqual(['b1']);
    store.close();
  });
});
