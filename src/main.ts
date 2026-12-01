import './style.css';
import { Player } from './player';
import { hintsAt, type HintView } from './lib/annotations';
import { isMirroredAt } from './lib/segments';
import { formatMs } from './lib/time';
import type { SaveStatusInfo } from './persist';
import {
  debugFailNextSaves,
  debugSetImportChunkDelay,
  exportProjectJson,
  importProjectJson,
  initStatePersistence,
  retrySave,
  setVideoName,
  state,
  whenSavesIdle,
} from './state';
import { el, mustGet } from './ui/dom';
import { initPanels, renderPanels } from './ui/panels';
import { initTimeline, renderTimeline, updatePlayhead } from './ui/timeline';

const video = mustGet<HTMLVideoElement>('video');
const dropHint = mustGet<HTMLDivElement>('dropHint');
const hintsEl = mustGet<HTMLDivElement>('hints');
const mirrorBadge = mustGet<HTMLSpanElement>('mirrorBadge');
const seekBadge = mustGet<HTMLSpanElement>('seekBadge');
const timeLabel = mustGet<HTMLSpanElement>('timeLabel');
const playBtn = mustGet<HTMLButtonElement>('playBtn');
const flipToggle = mustGet<HTMLInputElement>('flipToggle');
const fileInput = mustGet<HTMLInputElement>('fileInput');
const importInput = mustGet<HTMLInputElement>('importInput');
const saveStatusEl = mustGet<HTMLSpanElement>('saveStatus');
const retrySaveBtn = mustGet<HTMLButtonElement>('retrySaveBtn');

const DIR_TEXT = { left: '朝左', right: '朝右' } as const;
const DIR_ARROW = { left: '←', right: '→' } as const;

/* ---------- 每帧渲染：画面翻转与方向提示同源同刻 ---------- */

function renderFrame(): void {
  const t = state.displayedMs;
  const inMirror = isMirroredAt(state.mirrorSegments, t);
  const flipped = state.flipEnabled && inMirror;

  // 镜像段画面翻回（仅作用于画面，提示层不随动）
  video.classList.toggle('flipped', flipped);

  // 方向提示与当前帧同一原片时刻；镜像段内随画面翻转
  const hints = hintsAt(state.annotations, state.mirrorSegments, t, state.flipEnabled);
  hintsEl.replaceChildren(...hints.map(hintNode));

  mirrorBadge.hidden = !inMirror;
  mirrorBadge.textContent = flipped ? '镜像段 · 预览已翻转' : '镜像段 · 原始画面';

  timeLabel.textContent = `${formatMs(t)} / ${state.durationMs != null ? formatMs(state.durationMs) : '--:--.---'}`;
  updatePlayhead(t, playerPositioningTarget);
}

function hintNode(h: HintView): HTMLElement {
  const node = el('div', { class: `hint ${h.displayedDirection}` }, [
    el('span', { class: 'arrow', text: DIR_ARROW[h.displayedDirection] }),
  ]);
  const body = el('div', { class: 'hint-body' }, [
    el('span', { class: 'dir', text: DIR_TEXT[h.displayedDirection] }),
  ]);
  if (h.note) body.append(el('span', { class: 'note', text: h.note }));
  if (h.mirrored) {
    body.append(
      el('span', {
        class: 'flip-tag',
        text: `已随画面翻转（原片${DIR_TEXT[h.originalDirection]}）`,
      }),
    );
  }
  node.append(body);
  return node;
}

/* ---------- 播放器 ---------- */

let playerPositioningTarget: number | null = null;

const player = new Player(video, {
  onFrame(tMs) {
    state.displayedMs = tMs;
    renderFrame();
  },
  onPositioning(positioning, targetMs) {
    // 定位未完成：沿用上一帧与对应提示，仅给出状态指示
    playerPositioningTarget = positioning ? targetMs : null;
    seekBadge.hidden = !positioning;
    updatePlayhead(state.displayedMs, playerPositioningTarget);
  },
});
player.start();

/* ---------- 保存状态指示：待保存 / 已保存 / 保存失败可重试 ---------- */

function renderSaveStatus(info: SaveStatusInfo): void {
  saveStatusEl.className = `save-status ${info.status}`;
  retrySaveBtn.hidden = info.status !== 'error';
  if (info.status === 'saved') {
    saveStatusEl.textContent = '已保存';
    saveStatusEl.title = '所有改动已写入浏览器本地暂存';
  } else if (info.status === 'pending') {
    saveStatusEl.textContent =
      info.pendingCount > 1 ? `待保存…（${info.pendingCount} 条）` : '待保存…';
    saveStatusEl.title = '改动正在写入浏览器本地暂存，可继续播放与编辑';
  } else {
    saveStatusEl.textContent = '保存失败 · 改动已保留';
    saveStatusEl.title = info.errorMessage ? `写入失败：${info.errorMessage}` : '写入浏览器本地暂存失败';
  }
}

retrySaveBtn.onclick = () => retrySave();

/* ---------- 数据变更后的整体刷新 ---------- */

function refresh(): void {
  renderPanels(panelActions);
  renderTimeline();
  renderFrame();
}

const panelActions = {
  refresh,
  getDisplayedMs: () => state.displayedMs,
};

/* ---------- 视频文件 ---------- */

let objectUrl: string | null = null;

mustGet<HTMLButtonElement>('openBtn').onclick = () => fileInput.click();
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(file);
  player.reset();
  state.displayedMs = 0;
  state.durationMs = null;
  setVideoName(file.name);
  video.src = objectUrl;
  dropHint.hidden = true;
  fileInput.value = '';
});

video.addEventListener('loadedmetadata', () => {
  state.durationMs = player.durationMs;
  refresh();
});

/* ---------- 播放控制 ---------- */

function togglePlay(): void {
  if (video.paused) void video.play();
  else video.pause();
}

playBtn.onclick = togglePlay;
video.addEventListener('play', () => {
  playBtn.textContent = '⏸ 暂停';
});
video.addEventListener('pause', () => {
  playBtn.textContent = '▶ 播放';
});
mustGet<HTMLButtonElement>('stepBackBtn').onclick = () => player.stepFrames(-1);
mustGet<HTMLButtonElement>('stepFwdBtn').onclick = () => player.stepFrames(1);
mustGet<HTMLSelectElement>('rateSelect').addEventListener('change', (e) => {
  video.playbackRate = Number((e.target as HTMLSelectElement).value);
});

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement | null;
  if (target && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(target.tagName)) return;
  if (e.code === 'Space') {
    e.preventDefault();
    togglePlay();
  } else if (e.key === 'ArrowLeft') {
    player.seekTo(state.displayedMs - 1000);
  } else if (e.key === 'ArrowRight') {
    player.seekTo(state.displayedMs + 1000);
  } else if (e.key === ',') {
    player.stepFrames(-1);
  } else if (e.key === '.') {
    player.stepFrames(1);
  }
});

/* ---------- 预览开关 / 导入导出 ---------- */

flipToggle.addEventListener('change', () => {
  state.flipEnabled = flipToggle.checked;
  refresh();
});

mustGet<HTMLButtonElement>('exportBtn').onclick = () => {
  const base = (state.videoName ?? 'video').replace(/\.[^.]+$/, '');
  const blob = new Blob([exportProjectJson()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = el('a', {});
  a.href = url;
  a.download = `${base}.mirror-marks.json`;
  a.click();
  URL.revokeObjectURL(url);
};

mustGet<HTMLButtonElement>('importBtn').onclick = () => importInput.click();
importInput.addEventListener('change', async () => {
  const file = importInput.files?.[0];
  importInput.value = '';
  if (!file) return;
  try {
    importProjectJson(await file.text());
    refresh();
  } catch (err) {
    alert(err instanceof Error ? err.message : '标注文件导入失败');
  }
});

/* ---------- 启动 ---------- */

async function boot(): Promise<void> {
  initPanels(panelActions);
  initTimeline({ seekTo: (ms) => player.seekTo(ms) });
  // 读出最近一次完整保存的工程；旧版 localStorage 暂存会自动迁移
  await initStatePersistence(renderSaveStatus);
  flipToggle.checked = state.flipEnabled;
  if (state.videoName) {
    dropHint.textContent = `上次标注的视频：${state.videoName}，请重新打开该文件`;
  }
  refresh();
}

// 测试钩子（?persistDebug）：注入保存失败 / 等待保存排空，用于验证失败重试与刷新恢复
if (location.search.includes('persistDebug')) {
  (window as unknown as Record<string, unknown>).__persistDebug = {
    failNext: (n: number) => debugFailNextSaves(n),
    setChunkDelay: (ms: number) => debugSetImportChunkDelay(ms),
    whenIdle: () => whenSavesIdle(),
  };
}

void boot();
