// What asking a WebGL2 context for its state costs, in a worker on an
// OffscreenCanvas, which is where the emulator's graphics thread draws.
//
//   node tools/web/glquery.mjs [--browser chrome|chrome-software|firefox] [--frames 30]
//
// chrome and chrome-software are the same browser (the toolchain's Chrome for
// Testing, else Playwright's Chromium), on the graphics card and on
// SwiftShader; firefox is Playwright's.
//
// Setting state is queued for the browser's GPU process; asking for it is
// answered by the page's side for some state (bindings, the viewport) and by
// the GPU process for other state (blend factors, the scissor box, the colour
// mask), and then the thread stands still until that process has worked off
// everything queued. This prints, per kind of state, what one question costs
// after a frame's worth of commands (an upload and two clears), and what the
// same question costs right after: the numbers behind
// drivers/graphics/backend/ogl/web_gl_state.h in the fork, which answers the
// slow ones from a record (docs/emulator-port.md, "The emulator's own work on
// a frame"). Nothing of the emulator is loaded.
//
// The times are of this machine as it is: run it alone for numbers to quote.
import { chromium, firefox } from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, value, i, all) => {
  if (value.startsWith('--')) acc.push([value.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));
const which = typeof args.browser === 'string' ? args.browser : 'chrome';
const frames = Number(args.frames) || 30;
if (!['chrome', 'chrome-software', 'firefox'].includes(which)) {
  console.error('usage: node tools/web/glquery.mjs [--browser chrome|chrome-software|firefox] [--frames 30]');
  process.exit(2);
}

// The state the driver asks for somewhere (save_gl_state, the framebuffer and
// texture code), by the name WebGL2 has for it.
const NAMES = ['CURRENT_PROGRAM', 'TEXTURE_BINDING_2D', 'ARRAY_BUFFER_BINDING', 'ELEMENT_ARRAY_BUFFER_BINDING', 'VERTEX_ARRAY_BINDING',
  'FRAMEBUFFER_BINDING', 'READ_FRAMEBUFFER_BINDING', 'VIEWPORT', 'UNPACK_ALIGNMENT', 'MAX_TEXTURE_SIZE',
  'ACTIVE_TEXTURE', 'BLEND_SRC_RGB', 'BLEND_SRC_ALPHA', 'BLEND_DST_RGB', 'BLEND_DST_ALPHA', 'BLEND_EQUATION_RGB', 'BLEND_EQUATION_ALPHA',
  'SCISSOR_BOX', 'COLOR_WRITEMASK', 'UNPACK_ROW_LENGTH', 'PACK_ALIGNMENT', 'PACK_ROW_LENGTH', 'ALIASED_LINE_WIDTH_RANGE',
  'MAX_COLOR_ATTACHMENTS', 'IMPLEMENTATION_COLOR_READ_TYPE'];

const WORKER = `
onmessage = async (event) => {
  try {
    postMessage(await measure(event.data));
  } catch (error) {
    postMessage({ error: String(error && error.message ? error.message : error) });
  }
};
async function measure({ canvas, names, frames }) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) throw new Error('no WebGL2 context on an OffscreenCanvas in a worker');
  const target = gl.createFramebuffer();
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 176, 208, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  const pixels = new Uint8Array(176 * 208 * 4);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const ask = (name) => (name === 'isEnabled(BLEND)' ? gl.isEnabled(gl.BLEND) : gl.getParameter(gl[name]));
  const rows = [];
  for (const name of [...names, 'isEnabled(BLEND)']) {
    let first = 0;
    let second = 0;
    for (let i = 0; i < frames; i++) {
      await frame();
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 176, 208, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.clearColor(0, 0, i / frames, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const started = performance.now();
      ask(name);
      const between = performance.now();
      ask(name);
      first += between - started;
      second += performance.now() - between;
    }
    rows.push({ name, first: first / frames, second: second / frames });
  }
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return { rows, renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
}
`;
const PAGE = `<!doctype html><canvas id="c" width="352" height="416"></canvas><script>
const worker = new Worker('worker.js');
const canvas = document.getElementById('c').transferControlToOffscreen();
worker.onmessage = (event) => { window.result = event.data; };
worker.onerror = (event) => { window.result = { error: event.message || 'the worker failed' }; };
worker.postMessage({ canvas, names: ${JSON.stringify(NAMES)}, frames: ${frames} }, [canvas]);
</script>`;

const server = http.createServer((request, response) => {
  const worker = request.url === '/worker.js';
  response.statusCode = worker || request.url === '/' ? 200 : 404;
  response.setHeader('Content-Type', worker ? 'text/javascript' : 'text/html');
  // Isolated as the player's page is: without it the browsers round the
  // clock to a tenth of a millisecond (Chrome) or a whole one (Firefox).
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  response.end(worker ? WORKER : (request.url === '/' ? PAGE : ''));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

// Set by tools/env.sh. Without it Playwright's own Chromium is used.
const TOOLCHAIN = process.env.EKA2L1_TOOLCHAIN || '';
const root = path.join(TOOLCHAIN, 'chrome', 'chrome');
const chrome = TOOLCHAIN && fs.existsSync(root) ? path.join(root, fs.readdirSync(root).sort().pop(), 'chrome-linux64', 'chrome') : undefined;
const browser = which === 'firefox' ? await firefox.launch({ headless: true })
  : which === 'chrome-software' ? await chromium.launch({ headless: true, executablePath: chrome, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
    : await chromium.launch({ headless: true, executablePath: chrome, args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist'] });
let code = 0;
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.result, null, { timeout: 180000 });
  const { rows, renderer, error } = await page.evaluate(() => window.result);
  if (error) throw new Error(error);
  console.log(`${which} (${browser.version()}), ${renderer}: one question after a frame's commands, and the same one again, in ms (mean of ${frames})`);
  for (const row of rows) {
    console.log(`  ${row.name.padEnd(30)} ${row.first.toFixed(3).padStart(8)} ${row.second.toFixed(3).padStart(8)}${row.first >= 0.1 ? '   waits for the GPU process' : ''}`);
  }
} catch (error) {
  console.error(`glquery: ${error && error.message ? error.message : error}`);
  code = 1;
} finally {
  await browser.close();
  server.close();
}
process.exit(code);
