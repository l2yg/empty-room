const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const types = new Map([
  ['.mp4', 'video/mp4'], ['.webm', 'video/webm'], ['.ogv', 'video/ogg'],
  ['.mp3', 'audio/mpeg'], ['.wav', 'audio/wav'], ['.ogg', 'audio/ogg'],
  ['.m4a', 'audio/mp4'], ['.aac', 'audio/aac'], ['.flac', 'audio/flac'], ['.opus', 'audio/ogg'], ['.weba', 'audio/webm']
]);
function mediaPreview(item) {
  const type = types.get(path.extname(item.path).toLowerCase());
  return type ? { url: 'room-media://attachment/' + encodeURIComponent(item.id), type, kind: type.split('/')[0] } : null;
}
function installMediaProtocol(protocol, attachments) {
  protocol.handle('room-media', async request => {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    const empty = status => new Response(null, { status, headers });
    if (!['GET', 'HEAD'].includes(request.method)) return empty(405);
    let handle;
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'attachment' || url.username || url.password || url.port || url.search || url.hash || !/^\/[\da-f-]{36}$/i.test(url.pathname)) return empty(404);
      const item = attachments.get(url.pathname.slice(1)), media = mediaPreview(item);
      if (!media) return empty(415);
      handle = await fs.promises.open(item.path, 'r');
      const stat = await handle.stat(), size = stat.size;
      if (!stat.isFile() || !Number.isSafeInteger(size)) return empty(404);
      Object.assign(headers, { 'Content-Type': media.type, 'Accept-Ranges': 'bytes' });
      let start = 0, end = size - 1, status = 200;
      const range = request.headers.get('range');
      if (range && request.method === 'GET') {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (!match[1] && !match[2]) || !size) { headers['Content-Range'] = 'bytes */' + size; return empty(416); }
        if (!match[1]) { const suffix = Number(match[2]); start = Math.max(0, size - suffix); if (!Number.isSafeInteger(suffix) || suffix <= 0) start = size; }
        else { start = Number(match[1]); if (match[2]) end = Math.min(Number(match[2]), size - 1); }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) { headers['Content-Range'] = 'bytes */' + size; return empty(416); }
        status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
      headers['Content-Length'] = String(Math.max(0, end - start + 1));
      if (request.method === 'HEAD' || !size || request.signal.aborted) return empty(200);
      const stream = handle.createReadStream({ start, end, autoClose: true });
      handle = null;
      const abort = () => stream.destroy();
      request.signal.addEventListener('abort', abort, { once: true });
      stream.once('close', () => request.signal.removeEventListener('abort', abort));
      return new Response(Readable.toWeb(stream), { status, headers });
    } catch { return empty(404); }
    finally { if (handle) await handle.close().catch(() => {}); }
  });
}
module.exports = { mediaPreview, installMediaProtocol };
