/**
 * Dependency-free export runner. Requires Node >= 22, ffmpeg, a static server,
 * and Chrome with remote debugging enabled. Does not start or install anything.
 * node design-lab/render.mjs --output /absolute/export/directory
 * Use --stills to export only the six UI concepts and two film storyboards.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';

const args = process.argv.slice(2);
const value = (flag, fallback) => args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback;
const output = path.resolve(value('--output', './design-exports'));
const base = value('--url', 'http://localhost:8000/design-lab/');
const endpoint = value('--cdp', 'http://localhost:29229');
const fps = Number(value('--fps', '24'));
if (!Number.isInteger(fps) || fps < 1 || fps > 60) throw new Error('--fps must be an integer from 1 to 60');
await mkdir(output, { recursive: true });
const targetResponse = await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT' });
if (!targetResponse.ok) throw new Error(`Chrome CDP unavailable: ${targetResponse.status}`);
const target = await targetResponse.json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await once(socket, 'open');
let requestId = 0;
const pending = new Map();
socket.addEventListener('message', event => {
  const data = JSON.parse(event.data);
  if (!data.id) return;
  const request = pending.get(data.id);
  if (!request) return;
  clearTimeout(request.timer); pending.delete(data.id);
  if (data.error) request.reject(new Error(JSON.stringify(data.error)));
  else request.resolve(data.result);
});
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 30000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function navigate(query, width, height) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const loaded = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.removeEventListener('message', handler); reject(new Error('Navigation timed out')); }, 15000);
    function handler(event) {
      if (JSON.parse(event.data).method !== 'Page.loadEventFired') return;
      clearTimeout(timer); socket.removeEventListener('message', handler); resolve();
    }
    socket.addEventListener('message', handler);
  });
  await cdp('Page.navigate', { url: base + query });
  await loaded;
  await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
}
async function capture() {
  const result = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, optimizeForSpeed: true });
  return Buffer.from(result.data, 'base64');
}
await cdp('Page.enable');
try {
  for (const concept of ['signal', 'editorial', 'depth']) {
    for (const theme of ['light', 'dark']) {
      await navigate(`?export=ui&concept=${concept}&theme=${theme}`, 780, 1688);
      await writeFile(path.join(output, `ui-${concept}-${theme}.png`), await capture());
      console.log(`Exported UI: ${concept} / ${theme}`);
    }
  }
  for (const [film, duration, times] of [['signal', 15, [1, 4.5, 8.5, 12]], ['editorial', 12, [1, 3.5, 6.5, 10]]]) {
    await navigate(`?export=film&film=${film}`, 1080, 1920);
    for (let i = 0; i < times.length; i++) {
      await evaluate(`window.renderFrame(${times[i]})`);
      await writeFile(path.join(output, `film-${film}-frame-${i + 1}.png`), await capture());
    }
    if (args.includes('--stills')) continue;
    const filename = path.join(output, `promo-${film}-1080x1920.mp4`);
    const encoder = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-', '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', filename], { stdio: ['pipe', 'inherit', 'inherit'] });
    let encoderError;
    encoder.on('error', error => { encoderError = error; });
    encoder.stdin.on('error', error => { encoderError = error; });
    const finished = once(encoder, 'close');
    for (let frame = 0; frame < duration * fps; frame++) {
      if (encoderError || encoder.exitCode !== null) throw encoderError || new Error('ffmpeg exited early');
      await evaluate(`window.renderFrame(${frame / fps})`);
      if (!encoder.stdin.write(await capture())) await once(encoder.stdin, 'drain');
      if (frame % (fps * 3) === 0) console.log(`${film}: ${frame / fps}s / ${duration}s`);
    }
    encoder.stdin.end();
    const [code] = await finished;
    if (code !== 0 || encoderError) throw encoderError || new Error(`ffmpeg exited ${code}`);
    console.log(`Exported video: ${filename}`);
  }
} finally {
  socket.close();
  await fetch(`${endpoint}/json/close/${target.id}`).catch(() => {});
}
