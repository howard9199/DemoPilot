// In-page helpers injected before any page script runs:
//  - a drawn cursor that follows mouse events (headless Chromium renders none)
//  - a click pulse whose solid center dot lets tests find the click frame
//  - the full-screen sync marker
//  - an event log stamped with performance.now(), the same clock as the marker
export const SYNC_COLOR = { r: 255, g: 0, b: 255 }; // pure magenta, never used by real UIs
export const PULSE_COLOR = { r: 255, g: 59, b: 48 };
export const PULSE_DOT_RADIUS = 11;
export const PULSE_DOT_MS = 260;

export const OVERLAY_INIT_SCRIPT = `(() => {
  if (window.__dp) return;
  const dp = { events: [], markerEnd: null, cursor: null };
  window.__dp = dp;
  // window.__dpHideCursor = true: no drawn cursor or click pulse (post-production
  // draws a vector cursor instead); the sync marker and event log still work.
  const install = () => {
    if (window.__dpHideCursor || document.getElementById('__dp_cursor')) return;
    const c = document.createElement('div');
    c.id = '__dp_cursor';
    c.style.cssText = 'position:fixed;left:0;top:0;width:28px;height:28px;z-index:2147483646;pointer-events:none;transform:translate(960px,600px);will-change:transform;';
    c.innerHTML = '<svg width="28" height="28" viewBox="0 0 28 28"><path d="M3 2 L3 22 L8.5 17 L12.5 26 L16 24.5 L12 15.8 L19.5 15.8 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
    dp.cursor = c;
  };
  const move = (x, y) => { install(); if (!dp.cursor) return; dp.cursor.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)'; };
  const pulse = (x, y) => {
    const d = document.createElement('div');
    const r = ${PULSE_DOT_RADIUS};
    d.style.cssText = 'position:fixed;z-index:2147483645;pointer-events:none;border-radius:50%;left:' + (x - r) + 'px;top:' + (y - r) + 'px;width:' + (2 * r) + 'px;height:' + (2 * r) + 'px;background:rgb(${PULSE_COLOR.r},${PULSE_COLOR.g},${PULSE_COLOR.b});';
    const ring = document.createElement('div');
    ring.style.cssText = 'position:fixed;z-index:2147483645;pointer-events:none;border-radius:50%;left:' + (x - 14) + 'px;top:' + (y - 14) + 'px;width:28px;height:28px;border:3px solid rgba(${PULSE_COLOR.r},${PULSE_COLOR.g},${PULSE_COLOR.b},0.9);transition:transform 450ms ease-out, opacity 450ms ease-out;';
    document.documentElement.appendChild(d);
    document.documentElement.appendChild(ring);
    requestAnimationFrame(() => requestAnimationFrame(() => { ring.style.transform = 'scale(2.6)'; ring.style.opacity = '0'; }));
    setTimeout(() => d.remove(), ${PULSE_DOT_MS});
    setTimeout(() => ring.remove(), 520);
  };
  window.addEventListener('mousemove', (e) => move(e.clientX, e.clientY), true);
  window.addEventListener('mousedown', (e) => {
    dp.events.push({ type: 'mousedown', t: performance.now(), x: e.clientX, y: e.clientY });
    if (!window.__dpHideCursor) pulse(e.clientX, e.clientY);
  }, true);
  dp.mark = () => new Promise((resolve) => {
    const m = document.createElement('div');
    m.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgb(${SYNC_COLOR.r},${SYNC_COLOR.g},${SYNC_COLOR.b});';
    document.documentElement.appendChild(m);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      setTimeout(() => {
        m.remove();
        dp.markerEnd = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(dp.markerEnd)));
      }, 160);
    }));
  });
  dp.place = (x, y) => move(x, y);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})();`;
