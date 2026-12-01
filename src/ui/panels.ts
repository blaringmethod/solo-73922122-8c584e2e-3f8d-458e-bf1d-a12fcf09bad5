import type { Direction } from '../lib/annotations';
import { formatMs } from '../lib/time';
import {
  addAnnotation,
  addMirrorSegment,
  removeAnnotation,
  removeMirrorSegment,
  state,
  updateAnnotation,
  setMirrorSegments,
} from '../state';
import { el, mustGet } from './dom';

export interface PanelActions {
  /** 数据变更后刷新界面（面板、时间轴、当前帧预览）。 */
  refresh(): void;
  /** 当前显示帧的原片时刻（毫秒），用于“=当前帧”按钮。 */
  getDisplayedMs(): number;
}

const DIR_LABEL: Record<Direction, string> = { left: '朝左', right: '朝右' };

/** 读取整数毫秒输入；非法时返回 null。 */
function readMs(input: HTMLInputElement): number | null {
  const v = Number(input.value);
  if (input.value.trim() === '' || !Number.isFinite(v) || v < 0) return null;
  return Math.round(v);
}

function readInterval(startEl: HTMLInputElement, endEl: HTMLInputElement): { start: number; end: number } | null {
  const start = readMs(startEl);
  const end = readMs(endEl);
  if (start == null || end == null || end <= start) return null;
  return { start, end };
}

export function initPanels(actions: PanelActions): void {
  const mStart = mustGet<HTMLInputElement>('mStart');
  const mEnd = mustGet<HTMLInputElement>('mEnd');
  const aStart = mustGet<HTMLInputElement>('aStart');
  const aEnd = mustGet<HTMLInputElement>('aEnd');
  const aDir = mustGet<HTMLSelectElement>('aDir');
  const aNote = mustGet<HTMLInputElement>('aNote');

  mustGet<HTMLButtonElement>('mUseStart').onclick = () => {
    mStart.value = String(actions.getDisplayedMs());
  };
  mustGet<HTMLButtonElement>('mUseEnd').onclick = () => {
    mEnd.value = String(actions.getDisplayedMs());
  };
  mustGet<HTMLButtonElement>('aUseStart').onclick = () => {
    aStart.value = String(actions.getDisplayedMs());
  };
  mustGet<HTMLButtonElement>('aUseEnd').onclick = () => {
    aEnd.value = String(actions.getDisplayedMs());
  };

  mustGet<HTMLButtonElement>('mAdd').onclick = () => {
    const iv = readInterval(mStart, mEnd);
    if (!iv) {
      alert('镜像时段无效：请输入整数毫秒，且终点大于起点（含起点、不含终点）。');
      return;
    }
    addMirrorSegment(iv);
    mStart.value = '';
    mEnd.value = '';
    actions.refresh();
  };

  mustGet<HTMLButtonElement>('aAdd').onclick = () => {
    const iv = readInterval(aStart, aEnd);
    if (!iv) {
      alert('标注时段无效：请输入整数毫秒，且终点大于起点（含起点、不含终点）。');
      return;
    }
    addAnnotation({
      start: iv.start,
      end: iv.end,
      direction: aDir.value === 'right' ? 'right' : 'left',
      note: aNote.value.trim(),
    });
    aStart.value = '';
    aEnd.value = '';
    aNote.value = '';
    actions.refresh();
  };
}

/** 重新渲染两个编辑列表。 */
export function renderPanels(actions: PanelActions): void {
  renderMirrorList(actions);
  renderAnnoList(actions);
}

function msEditor(value: number, onCommit: (ms: number) => void): HTMLInputElement {
  const input = el('input', { type: 'number', min: 0, step: 1, value, class: 'ms' });
  input.addEventListener('change', () => {
    const v = readMs(input);
    if (v == null) {
      input.value = String(value);
      return;
    }
    onCommit(v);
  });
  return input;
}

function renderMirrorList(actions: PanelActions): void {
  const list = mustGet<HTMLUListElement>('mirrorList');
  list.replaceChildren();
  if (state.mirrorSegments.length === 0) {
    list.append(el('li', { class: 'empty', text: '尚未标记镜像时段' }));
    return;
  }
  state.mirrorSegments.forEach((seg, index) => {
    const startInput = msEditor(seg.start, (ms) => {
      if (ms >= seg.end) {
        alert('起点必须小于终点（含起点、不含终点）。');
      } else {
        setMirrorSegments(state.mirrorSegments.map((s, i) => (i === index ? { ...s, start: ms } : s)));
      }
      actions.refresh();
    });
    const endInput = msEditor(seg.end, (ms) => {
      if (ms <= seg.start) {
        alert('终点必须大于起点（含起点、不含终点）。');
      } else {
        setMirrorSegments(state.mirrorSegments.map((s, i) => (i === index ? { ...s, end: ms } : s)));
      }
      actions.refresh();
    });
    list.append(
      el('li', { class: 'item mirror-item' }, [
        el('span', { class: 'tag', text: '镜像' }),
        startInput,
        el('span', { text: '→' }),
        endInput,
        el('span', {
          class: 'hint-text',
          text: `${formatMs(seg.start)} – ${formatMs(seg.end)}`,
        }),
        el('button', {
          class: 'danger',
          text: '删除',
          onclick: () => {
            removeMirrorSegment(index);
            actions.refresh();
          },
        }),
      ]),
    );
  });
}

function renderAnnoList(actions: PanelActions): void {
  const list = mustGet<HTMLUListElement>('annoList');
  list.replaceChildren();
  if (state.annotations.length === 0) {
    list.append(el('li', { class: 'empty', text: '尚未添加方向标注' }));
    return;
  }
  for (const a of state.annotations) {
    const startInput = msEditor(a.start, (ms) => {
      if (ms >= a.end) {
        alert('起点必须小于终点（含起点、不含终点）。');
      } else {
        updateAnnotation(a.id, { start: ms });
      }
      actions.refresh();
    });
    const endInput = msEditor(a.end, (ms) => {
      if (ms <= a.start) {
        alert('终点必须大于起点（含起点、不含终点）。');
      } else {
        updateAnnotation(a.id, { end: ms });
      }
      actions.refresh();
    });
    const dirSelect = el('select', { class: 'dir' }, [
      el('option', { value: 'left', text: '朝左（原画面）' }),
      el('option', { value: 'right', text: '朝右（原画面）' }),
    ]);
    dirSelect.value = a.direction;
    dirSelect.addEventListener('change', () => {
      updateAnnotation(a.id, { direction: dirSelect.value === 'right' ? 'right' : 'left' });
      actions.refresh();
    });
    const noteInput = el('input', { type: 'text', value: a.note, placeholder: '动作说明', class: 'note' });
    noteInput.addEventListener('change', () => {
      updateAnnotation(a.id, { note: noteInput.value.trim() });
      actions.refresh();
    });
    list.append(
      el('li', { class: `item anno-item ${a.direction}` }, [
        el('span', { class: 'tag', text: DIR_LABEL[a.direction] }),
        startInput,
        el('span', { text: '→' }),
        endInput,
        dirSelect,
        noteInput,
        el('button', {
          class: 'danger',
          text: '删除',
          onclick: () => {
            removeAnnotation(a.id);
            actions.refresh();
          },
        }),
      ]),
    );
  }
}
