// Frame times in any browser, on any device, with nothing but its address bar: serves a build (dist/) and, to a page
// opened with ?qa=<name>, adds a script that waits for the page to settle, scrolls it from top to bottom at a steady
// speed and posts every frame's length back here, where they are printed per section.
//   npx vite build && node scripts/qa-anywhere.mjs [port=4300] [dir=dist]
//   Mac:        open -a Safari "http://localhost:4300/?qa=safari"        (the tab must stay in front and on screen)
//   simulator:  xcrun simctl openurl booted "http://localhost:4300/?qa=sim"
//   a phone on the same Wi-Fi: http://<this Mac's address>:4300/?qa=iphone   (the addresses are printed below)
// Options in the address: &speed=1400 (px a second), &wait=9000 (ms before it scrolls), &deep=1 (what the page did in
// each long frame), &css=<rules> (the page with a style sheet added: a trial without a filter, say).
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync, readFileSync, appendFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import { gzipSync } from 'node:zlib';

const PORT = Number(process.argv[2] ?? 4300);
const ROOT = resolve(process.argv[3] ?? 'dist');
const OUT = process.env.QA_OUT; // a file to add each result to, a line of JSON each
// gzipped as the live server does it (nginx: text, scripts, styles, 3D models and point clouds), so the bytes on the wire are the live site's
const ZIPPED = new Set(['.html', '.js', '.css', '.json', '.svg', '.xml', '.txt', '.glb', '.bin']);
const zipped = new Map();
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream', '.bands': 'application/octet-stream', '.mp4': 'video/mp4', '.m4a': 'audio/mp4', '.woff2': 'font/woff2', '.txt': 'text/plain', '.xml': 'application/xml', '.wasm': 'application/wasm' };

// What runs in the page.
const PROBE = `<script>(async () => {
  const q = new URLSearchParams(location.search); const tag = q.get('qa'); if (!tag) return;
  // &css=<rules>: a style sheet added to the page, to try it without something (a filter, a blur) before changing it
  if (q.get('css')) document.head.appendChild(document.createElement('style')).textContent = q.get('css');
  // &deep=1: what a long frame was spent on. Times the page's own frame callbacks and timers, and the calls that send
  // pictures, buffers and shaders to the GPU or draw pictures on a 2D canvas (they decode them on the spot).
  const work = {}; const spend = (name, ms) => { const w = (work[name] ||= [0, 0]); w[0]++; w[1] += ms; };
  if (q.has('deep')) {
    const timed = (name, fn) => function (...args) { const t = performance.now(); try { return fn.apply(this, args); } finally { spend(name, performance.now() - t); } };
    for (const proto of [self.WebGLRenderingContext && WebGLRenderingContext.prototype, self.WebGL2RenderingContext && WebGL2RenderingContext.prototype]) if (proto)
      for (const name of ['texImage2D', 'texSubImage2D', 'texStorage2D', 'compressedTexImage2D', 'generateMipmap', 'bufferData', 'bufferSubData', 'compileShader', 'linkProgram', 'getProgramParameter', 'getProgramInfoLog', 'getShaderParameter', 'getUniformLocation', 'useProgram', 'readPixels', 'clear', 'drawElements', 'drawArrays', 'blitFramebuffer']) if (proto[name]) proto[name] = timed('gl.' + name, proto[name]);
    CanvasRenderingContext2D.prototype.drawImage = timed('2d.drawImage', CanvasRenderingContext2D.prototype.drawImage);
    CanvasRenderingContext2D.prototype.getImageData = timed('2d.getImageData', CanvasRenderingContext2D.prototype.getImageData);
    // and what came into the page meanwhile, which the browser then has to lay out, decode and paint by itself:
    // new WebGL contexts, elements added, pictures loaded (in megapixels), videos
    const context = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, ...rest) { const had = this.__ctx; this.__ctx = true; const t = performance.now(); try { return context.call(this, type, ...rest); } finally { if (!had) spend('new ' + type + ' context', performance.now() - t); } };
    new MutationObserver((list) => { let n = 0; for (const m of list) for (const node of m.addedNodes) n += 1 + (node.querySelectorAll ? node.querySelectorAll('*').length : 0); if (n) spend('+elements', n); }).observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('load', (e) => { const el = e.target; if (el.tagName === 'IMG') spend('+pictures Mpx', (el.naturalWidth * el.naturalHeight) / 1e6); else if (el.tagName === 'IFRAME') spend('+iframe', 1); }, true);
    document.addEventListener('loadeddata', (e) => e.target.tagName === 'VIDEO' && spend('+video', 1), true);
    const raf = self.requestAnimationFrame.bind(self); self.requestAnimationFrame = (fn) => raf(timed('frame callbacks', fn));
    const later = self.setTimeout.bind(self); self.setTimeout = (fn, ...rest) => later(typeof fn === 'function' ? timed('timers', fn) : fn, ...rest);
    const port = MessagePort.prototype; const desc = Object.getOwnPropertyDescriptor(port, 'onmessage'); Object.defineProperty(port, 'onmessage', { set(fn) { desc.set.call(this, fn && timed('react', fn)); }, get() { return desc.get.call(this); } });
  }
  const speed = Number(q.get('speed') || 1400);
  const say = (text) => { let el = document.getElementById('qa-note'); if (!el) { el = document.createElement('div'); el.id = 'qa-note'; el.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;font:12px monospace;color:#0f0;background:#000a;padding:2px 6px;pointer-events:none'; document.body.appendChild(el); } el.textContent = text; };
  await new Promise((r) => setTimeout(r, Number(q.get('wait') || 9000)));
  say('qa: measuring');
  const name = () => { const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); for (let n = el; n && n !== document.body; n = n.parentElement) { if (n.id && n.id !== 'root') return '#' + n.id; if (n.dataset && n.dataset.flow) return 'flow:' + n.dataset.flow; } return '?'; };
  let gpu = ''; try { const c = document.createElement('canvas').getContext('webgl2'); const e = c.getExtension('WEBGL_debug_renderer_info'); gpu = e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : ''; } catch {}
  const frames = []; let hidden = document.hidden; document.addEventListener('visibilitychange', () => (hidden = hidden || document.hidden));
  await new Promise((done) => {
    const max = document.documentElement.scrollHeight - innerHeight; let y = 0, last = performance.now(), n = 0, label = name();
    const step = (now) => { const dt = now - last; last = now; if (n++ % 6 === 0) label = name(); const frame = [Math.round(y), Math.round(dt * 10) / 10, label];
      if (dt > 34) frame.push(Object.entries(work).filter(([k, w]) => w[1] >= 2 || k[0] === '+' || k.startsWith('new')).sort((a, b) => b[1][1] - a[1][1]).slice(0, 8).map(([k, w]) => (k[0] === '+' ? k + ' ' + Math.round(w[1] * 10) / 10 : k + ' ' + Math.round(w[1]) + 'ms') + ' x' + w[0]).join(', '));
      for (const k in work) delete work[k];
      frames.push(frame); y += speed * Math.min(dt, 50) / 1000; if (y >= max) return done(); scrollTo(0, y); requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  const canvases = [...document.querySelectorAll('canvas')].filter((c) => c.width > 300).map((c) => c.width + 'x' + c.height);
  await fetch('/__qa', { method: 'POST', body: JSON.stringify({ tag, ua: navigator.userAgent, w: innerWidth, h: innerHeight, dpr: devicePixelRatio, gpu, hidden, speed, canvases, frames }) });
  say('qa: done, ' + frames.length + ' frames');
})();</script>`;

function report(r) {
  const frames = r.frames.slice(2);
  const stat = (a) => { const s = [...a].sort((x, y) => x - y); const sum = a.reduce((x, y) => x + y, 0); const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))]; return `fps ${(1000 / (sum / a.length)).toFixed(1).padStart(5)}  med ${q(0.5).toFixed(1)}  p95 ${q(0.95).toFixed(1)}  max ${s[s.length - 1].toFixed(0)}  >34:${a.filter((x) => x > 34).length} >50:${a.filter((x) => x > 50).length} >100:${a.filter((x) => x > 100).length}  n=${a.length}`; };
  const by = new Map(); for (const f of frames) by.set(f[2], [...(by.get(f[2]) ?? []), f[1]]);
  console.log(`\n== ${r.tag} | ${r.w}x${r.h}@${r.dpr} | ${r.speed}px/s | ${r.gpu || 'gpu ?'}${r.hidden ? ' | THE TAB WAS HIDDEN: not a measurement' : ''}\n   ${r.ua}`);
  console.log('ALL'.padEnd(14), stat(frames.map((f) => f[1])));
  for (const [k, v] of by) console.log(k.padEnd(14), stat(v));
  console.log('worst:', [...frames].sort((a, b) => b[1] - a[1]).slice(0, 10).map((f) => `${f[1].toFixed(0)}ms @${f[0]} ${f[2]}`).join(' | '));
  for (const f of [...frames].filter((f) => f[3] !== undefined).sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`   ${f[1].toFixed(0)}ms @${f[0]} ${f[2]}: ${f[3] || 'nothing of the page\'s own (the browser: decoding, layout, painting, the GPU)'}`);
  console.log('canvases:', r.canvases.join(' '));
  if (OUT) appendFileSync(OUT, JSON.stringify(r) + '\n');
}

createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__qa' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => { try { report(JSON.parse(body)); } catch (e) { console.log('bad report', e.message); } res.end('ok'); });
    return;
  }
  let file = normalize(join(ROOT, decodeURIComponent(url.pathname)));
  if (!file.startsWith(ROOT)) return void res.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) return void res.writeHead(404).end('not found');
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  if (extname(file) === '.html') {
    const html = readFileSync(file, 'utf8');
    const page = Buffer.from(url.searchParams.has('qa') ? html.replace('</body>', PROBE + '</body>') : html);
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    return void res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...(gz ? { 'content-encoding': 'gzip' } : {}) }).end(gz ? gzipSync(page) : page);
  }
  if (ZIPPED.has(extname(file)) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    if (!zipped.has(file)) zipped.set(file, gzipSync(readFileSync(file)));
    const body = zipped.get(file);
    return void res.writeHead(200, { 'content-type': type, 'content-encoding': 'gzip', 'content-length': body.length, 'cache-control': 'max-age=600' }).end(body);
  }
  const size = statSync(file).size;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
  if (range) {
    const start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1, 'accept-ranges': 'bytes' });
    return void createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'max-age=600' });
  createReadStream(file).pipe(res);
}).listen(PORT, '0.0.0.0', () => {
  const addresses = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => `http://${a.address}:${PORT}/?qa=phone`);
  console.log(`serving ${ROOT} on http://localhost:${PORT}/?qa=<name>\nfrom another device: ${addresses.join('  ') || 'no network'}`);
});
