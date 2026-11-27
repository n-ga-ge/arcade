// One control API request to the emulator of a page, answered as it is: the
// status, the content type and the body's bytes. The session tools
// (explore.mjs, nettest.mjs --serve) pass it on under /api?raw=1, which is
// what tools/re/dbg.py speaks: it reads memory and pictures, which the text
// form of /api cannot carry.

// A request may take as long as it asks for (a processor profile of a
// minute); this is only so that a page that died does not hold a tool forever.
export const RAW_MS = 300000;

// `body` is a Buffer (or a string): it reaches the emulator byte for byte, so a
// tool can upload a file (PUT /v1/files), not only send JSON.
export async function rawRequest(page, method, target, body) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body || '', 'utf8');
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${method} ${target}: no answer in ${RAW_MS / 1000} s`)), RAW_MS);
  });
  try {
    const answer = await Promise.race([late, page.evaluate(async ([m, t, b]) => {
      const r = await window.eka2l1.request(m, t, b ? Uint8Array.from(atob(b), (c) => c.charCodeAt(0)) : null);
      let binary = '';
      for (let i = 0; i < r.body.length; i += 0x8000) binary += String.fromCharCode.apply(null, r.body.subarray(i, i + 0x8000));
      return { status: r.status, type: r.type, body: btoa(binary) };
    }, [method, target, bytes.toString('base64')])]);
    return { status: answer.status, type: answer.type || 'application/octet-stream', bytes: Buffer.from(answer.body, 'base64') };
  } finally {
    clearTimeout(timer);
  }
}

// The answer to /api?raw=1: the status in a header, the body untouched.
export function sendRaw(response, answer) {
  response.setHeader('X-Status', String(answer.status));
  response.setHeader('Content-Type', answer.type);
  response.end(answer.bytes);
}
