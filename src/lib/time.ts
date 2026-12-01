/** 毫秒时间显示与钳制工具。 */

export function clampMs(t: number, min: number, max: number): number {
  return Math.min(Math.max(t, min), max);
}

/** 把毫秒格式化为 mm:ss.mmm（超过一小时为 h:mm:ss.mmm）。 */
export function formatMs(ms: number): string {
  const neg = ms < 0;
  let t = Math.abs(Math.round(ms));
  const milli = t % 1000;
  t = (t - milli) / 1000;
  const s = t % 60;
  t = (t - s) / 60;
  const m = t % 60;
  const h = (t - m) / 60;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const core = `${pad(m)}:${pad(s)}.${pad(milli, 3)}`;
  return (neg ? '-' : '') + (h > 0 ? `${h}:${core}` : core);
}
