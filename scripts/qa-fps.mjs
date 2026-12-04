// Frame times while the page scrolls at a steady speed, per section, with the long frames and what ran in them
// (Long Animation Frames), in Chrome over the DevTools protocol.
//   node scripts/qa-fps.mjs <label> [url] [--mobile] [--cpu=4] [--speed=1400] [--profile] [--from=0 --to=1]
// Against a build: `npx vite build`, `npx vite preview --port 4199`, then http://[::1]:4199/ (the preview listens on
// IPv6 only). CHROME is the browser's binary: Chrome for Testing by default (Playwright's download), as Chrome 157
// from /Applications no longer opens the debugging port. Close other heavy apps first (iOS simulators above all):
// a loaded Mac gives frames of seconds that are not the page's.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const HERE = tmpdir();
const args = process.argv.slice(2);
const flag = (n, d) => { const a = args.find((x) => x.startsWith(`--${n}`)); return a ? (a.includes('=') ? a.split('=')[1] : true) : d; };
const label = args[0] ?? 'run';
const URL_ = args[1] && !args[1].startsWith('--') ? args[1] : 'http://localhost:5199/';
const mobile = !!flag('mobile', false);
const cpu = Number(flag('cpu', 1));
const speed = Number(flag('speed', 1400));
const headed = !!flag('headed', false);
const profile = !!flag('profile', false);
const from = Number(flag('from', 0));
const to = Number(flag('to', 1));
const PORT = 9400 + Math.floor(Math.random() * 300);
const PROFILE = join(HERE, `.prof-${PORT}`);
mkdirSync(PROFILE, { recursive: true });

const CHROME = process.env.CHROME ?? `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const chrome = spawn(CHROME, [
  ...(headed ? [] : ['--headless=new']), `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--hide-scrollbars', '--no-first-run',
  '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' });
const done = () => { try { chrome.kill('SIGKILL'); } catch {} try { rmSync(PROFILE, { recursive: true, force: true }); } catch {} };
process.on('exit', done);

async function devtools(path, method = 'GET') {
  for (let i = 0; i < 80; i++) { try { return await (await fetch(`http://127.0.0.1:${PORT}${path}`, { method })).json(); } catch { await sleep(200); } }
  throw new Error('no devtools');
}
const target = await devtools('/json/new?about:blank', 'PUT');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map(); const problems = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  else if (msg.method === 'Runtime.exceptionThrown') problems.push('exception: ' + (msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text).slice(0, 300));
  else if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) problems.push(msg.params.type + ': ' + msg.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 300));
});
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };

await send('Runtime.enable'); await send('Page.enable');
const vp = mobile ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } : { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false };
await send('Emulation.setDeviceMetricsOverride', vp);
await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
if (mobile) await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' });
if (cpu > 1) await send('Emulation.setCPUThrottlingRate', { rate: cpu });
await send('Page.navigate', { url: URL_ }); 
await sleep(9000); // load, idle work, scene warm-up
if (!mobile) { // a mouse on the page, as a visitor has
  for (let i = 0; i < 6; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 500 + i * 40, y: 400 + i * 10 }); await sleep(30); }
}
const gpu = await evaluate(`(() => { const c = document.createElement('canvas').getContext('webgl2'); const e = c && c.getExtension('WEBGL_debug_renderer_info'); return e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'none'; })()`);
if (profile) { await send('Profiler.enable'); await send('Profiler.setSamplingInterval', { interval: 500 }); await send('Profiler.start'); }

let mouse = null;
if (!mobile) { // keep the pointer wandering while the page scrolls
  let t = 0; mouse = setInterval(() => { t += 0.05; send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(720 + Math.cos(t) * 400), y: Math.round(450 + Math.sin(t * 1.3) * 250) }).catch(() => {}); }, 33);
}

const result = await evaluate(`new Promise((resolve) => {
  const max = document.documentElement.scrollHeight - innerHeight;
  const y0 = max * ${from}, y1 = max * ${to};
  const frames = [];
  const lafs = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) lafs.push({ start: e.startTime, dur: e.duration, block: e.blockingDuration, render: Math.round(e.startTime + e.duration - (e.renderStart || e.startTime + e.duration)), layout: Math.round(e.startTime + e.duration - (e.styleAndLayoutStart || e.startTime + e.duration)), scripts: (e.scripts || []).map((s) => ({ d: Math.round(s.duration), f: (s.sourceURL || '').split('/').pop().split('?')[0] + ':' + s.sourceFunctionName, inv: s.invoker, forced: Math.round(s.forcedStyleAndLayoutDuration) })).filter((s) => s.d > 4) }); }).observe({ type: 'long-animation-frame', buffered: false }); } catch {}
  const name = () => {
    const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    let best = '?';
    for (let n = el; n && n !== document.body; n = n.parentElement) { if (n.id) { best = '#' + n.id; break; } if (n.dataset && n.dataset.flow) { best = 'flow:' + n.dataset.flow; break; } if (n.tagName === 'SECTION') { best = n.getAttribute('aria-label') || n.className.split(' ')[0] || 'section'; break; } }
    return best;
  };
  window.scrollTo({ top: y0, behavior: 'instant' });
  let y = y0, last = performance.now(), n = 0, label = name();
  const step = (now) => {
    const dt = now - last; last = now;
    if (n++ % 6 === 0) label = name();
    frames.push([Math.round(y), +dt.toFixed(2), label, now]);
    y += ${speed} * Math.min(dt, 50) / 1000;
    if (y >= y1) return setTimeout(() => resolve({ frames, lafs, max, canvases: [...document.querySelectorAll('canvas')].map((c) => c.width + 'x' + c.height) }), 300);
    window.scrollTo({ top: y, behavior: 'instant' });
    requestAnimationFrame(step);
  };
  setTimeout(() => { last = performance.now(); requestAnimationFrame(step); }, 600);
})`);
if (mouse) clearInterval(mouse);
let prof = null;
if (profile) prof = (await send('Profiler.stop')).profile;

const frames = result.frames.slice(2);
const by = new Map();
for (const f of frames) { if (!by.has(f[2])) by.set(f[2], []); by.get(f[2]).push(f[1]); }
const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))]; const sum = a.reduce((x, y) => x + y, 0); return { n: a.length, fps: +(1000 / (sum / a.length)).toFixed(1), med: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), p99: +q(0.99).toFixed(1), max: +s[s.length - 1].toFixed(1), over20: a.filter((x) => x > 20).length, over34: a.filter((x) => x > 34).length, over50: a.filter((x) => x > 50).length }; };
const all = stat(frames.map((f) => f[1]));
console.log(`\n== ${label} | ${mobile ? 'mobile 390x844@3' : 'desktop 1440x900@2'} | cpu ${cpu}x | ${speed}px/s | GPU: ${gpu}`);
console.log('ALL', JSON.stringify(all));
const order = []; for (const f of frames) if (order[order.length - 1] !== f[2]) order.push(f[2]);
const seen = new Set();
for (const k of order) { if (seen.has(k)) continue; seen.add(k); const s = stat(by.get(k)); console.log(k.padEnd(28), `fps ${String(s.fps).padStart(5)}  med ${s.med}  p95 ${s.p95}  max ${s.max}  >20:${s.over20} >34:${s.over34} >50:${s.over50}  n=${s.n}`); }
// the worst frames, where they were
const worst = [...frames].sort((a, b) => b[1] - a[1]).slice(0, 14).map((f) => `${f[1]}ms @${f[0]} ${f[2]}`);
console.log('worst:', worst.join(' | '));
const lafs = result.lafs.sort((a, b) => b.dur - a.dur).slice(0, 10);
const at = (t) => { let b = result.frames[0]; for (const f of result.frames) { if (f[3] > t) break; b = f; } return `@${b[0]} ${b[2]}`; };
for (const l of lafs) console.log('LAF', Math.round(l.dur), 'ms block', Math.round(l.block), 'render', l.render, 'layout', l.layout, at(l.start + l.dur), JSON.stringify(l.scripts).slice(0, 330));
if (problems.length) console.log('problems:', [...new Set(problems)].slice(0, 8).join('\n  '));
if (prof) {
  // self time per function
  const self = new Map(); const total = prof.endTime - prof.startTime; const byId = new Map(prof.nodes.map((n) => [n.id, n]));
  const dts = prof.timeDeltas; prof.samples.forEach((id, i) => { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop().split('?')[0]}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) || 0) + dts[i]); });
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 45);
  console.log('-- CPU profile self time (ms of', Math.round(total / 1000), ')');
  for (const [k, v] of top) console.log(String(Math.round(v / 1000)).padStart(6), k);
}
ws.close(); done(); process.exit(0);
