import { splitIntervalBySegments } from '../lib/segments';
import { effectiveDirection } from '../lib/annotations';
import { formatMs } from '../lib/time';
import { state } from '../state';
import { el, mustGet } from './dom';

export interface TimelineActions {
  seekTo(ms: number): void;
}

const DIR_LABEL = { left: '朝左', right: '朝右' } as const;
const DIR_ARROW = { left: '←', right: '→' } as const;

/**
 * 渲染时间轴：镜像段轨道 + 方向标注轨道。
 * 标注在镜像边界处切分，按各段分别渲染（镜像段内为预览翻转后的方向）。
 */
export function renderTimeline(): void {
  const mirrorTrack = mustGet<HTMLDivElement>('mirrorTrack');
  const annoTrack = mustGet<HTMLDivElement>('annoTrack');
  mirrorTrack.replaceChildren();
  annoTrack.replaceChildren();

  const duration = state.durationMs;
  if (duration == null || duration <= 0) {
    annoTrack.append(el('div', { class: 'track-empty', text: '加载视频后显示时间轴' }));
    return;
  }

  const pct = (ms: number) => `${(ms / duration) * 100}%`;

  for (const seg of state.mirrorSegments) {
    if (seg.end <= 0 || seg.start >= duration) continue;
    const start = Math.max(0, seg.start);
    const end = Math.min(duration, seg.end);
    const segEl = el('div', {
      class: 'seg mirror',
      title: `镜像段 ${formatMs(seg.start)} – ${formatMs(seg.end)}（含起点、不含终点）`,
    }, [el('span', { class: 'glyph', text: '镜像' })]);
    segEl.style.left = pct(start);
    segEl.style.width = pct(end - start);
    mirrorTrack.append(segEl);
  }

  for (const a of state.annotations) {
    const pieces = splitIntervalBySegments(a, state.mirrorSegments);
    for (const piece of pieces) {
      if (piece.end <= 0 || piece.start >= duration) continue;
      const start = Math.max(0, piece.start);
      const end = Math.min(duration, piece.end);
      // 该段在预览中实际显示的方向：镜像段内随画面翻转
      const shown = effectiveDirection(a.direction, piece.mirrored && state.flipEnabled);
      const pieceEl = el('div', {
        class: `seg anno ${a.direction}${piece.mirrored ? ' mirrored' : ''}`,
        title:
          `${formatMs(a.start)} – ${formatMs(a.end)} 原片${DIR_LABEL[a.direction]}` +
          (piece.mirrored ? '（镜像段，预览显示为' + DIR_LABEL[shown] + '）' : '') +
          (a.note ? ` · ${a.note}` : ''),
      }, [el('span', { class: 'glyph', text: DIR_ARROW[shown] })]);
      pieceEl.style.left = pct(start);
      pieceEl.style.width = pct(end - start);
      annoTrack.append(pieceEl);
    }
  }
}

/** 更新播放头与定位目标标记（每帧调用，开销小）。 */
export function updatePlayhead(displayedMs: number, targetMs: number | null): void {
  const duration = state.durationMs;
  const playhead = mustGet<HTMLDivElement>('playhead');
  const target = mustGet<HTMLDivElement>('targetMarker');
  if (duration == null || duration <= 0) {
    playhead.style.left = '0%';
    target.hidden = true;
    return;
  }
  playhead.style.left = `${(displayedMs / duration) * 100}%`;
  if (targetMs != null) {
    target.hidden = false;
    target.style.left = `${(Math.min(targetMs, duration) / duration) * 100}%`;
  } else {
    target.hidden = true;
  }
}

/** 绑定时间轴点击 / 拖动定位。 */
export function initTimeline(actions: TimelineActions): void {
  const timeline = mustGet<HTMLDivElement>('timeline');
  let scrubbing = false;

  const seekFromEvent = (e: PointerEvent) => {
    const duration = state.durationMs;
    if (duration == null || duration <= 0) return;
    const rect = timeline.getBoundingClientRect();
    const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    actions.seekTo(Math.round(ratio * duration));
  };

  timeline.addEventListener('pointerdown', (e) => {
    scrubbing = true;
    timeline.setPointerCapture(e.pointerId);
    seekFromEvent(e);
  });
  timeline.addEventListener('pointermove', (e) => {
    if (scrubbing) seekFromEvent(e);
  });
  timeline.addEventListener('pointerup', () => {
    scrubbing = false;
  });
  timeline.addEventListener('pointercancel', () => {
    scrubbing = false;
  });
}
