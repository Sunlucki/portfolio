// node scripts/capture-page.mjs <out.png> <url> [wait ms]   (CHROME=<a Chrome binary>)  → the top 1280 x 3072 of a page as a visitor sees it, after scrolling through it once (lazy pictures, reveals)
import { spawn } from 'node:child_process'; import { mkdirSync, rmSync, writeFileSync } from 'node:fs'; import { setTimeout as sleep } from 'node:timers/promises';
const [out, url, wait = '6000'] = process.argv.slice(2);
const PORT = 9600 + Math.floor(Math.random() * 90); const PROFILE = `${import.meta.dirname}/.page-${PORT}`; mkdirSync(PROFILE, { recursive: true });
const chrome = spawn(process.env.CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--hide-scrollbars', '--enable-gpu', '--use-angle=metal', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch {} try { rmSync(PROFILE, { recursive: true, force: true }); } catch {} });
let target; for (let i = 0; i < 80 && !target; i++) { try { target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json(); } catch { await sleep(200); } }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map(); ws.addEventListener('message', (m) => { const msg = JSON.parse(m.data); pending.get(msg.id)?.(msg); });
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, (m) => res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
await send('Page.enable'); await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url }); await sleep(Number(wait));
const run = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;
const height = await run(`(async () => { for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 3400); y += 300) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 350)); } scrollTo(0, 0); await new Promise((r) => setTimeout(r, 1500)); return document.documentElement.scrollHeight; })()`);
const h = Math.min(height, 3072);
const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height: h, scale: 1 } });
writeFileSync(out, Buffer.from(data, 'base64')); console.log(out, 'page height', height, 'kept', h); ws.close(); process.exit(0);
