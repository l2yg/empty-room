const { nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const { containedFile } = require('./local-files.cjs');

const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const textExtensions = new Set(['.txt', '.md', '.json', '.csv', '.tsv', '.log', '.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.css', '.html', '.xml', '.yaml', '.yml', '.toml', '.sql']);
const maxImageBytes = 20 * 1024 * 1024;
const maxTextBytes = 4 * 1024 * 1024;
class ChatAttachments {
  constructor(app) {
    this.directory = path.join(app.getPath('userData'), 'tmp', 'chat-attachments');
    this.catalog = path.join(this.directory, 'catalog.json');
    fs.mkdirSync(this.directory, { recursive: true });
    this.items = new Map(fs.existsSync(this.catalog) ? JSON.parse(fs.readFileSync(this.catalog, 'utf8')).map(item => [item.id, item]) : []);
  }
  save(item) {
    this.items.set(item.id, item);
    const temporary = this.catalog + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify([...this.items.values()]), 'utf8');
    fs.renameSync(temporary, this.catalog);
    return this.describe(item);
  }
  get(id) {
    const item = this.items.get(id);
    if (!item || !fs.existsSync(item.path) || !fs.statSync(item.path).isFile()) throw new Error('첨부 파일을 찾을 수 없습니다. 다시 등록해주세요.');
    return item;
  }
  describe(item) {
    const result = { ...item };
    if (item.kind === 'image') {
      const image = nativeImage.createFromPath(item.path);
      if (!image.isEmpty()) {
        const size = image.getSize(), scale = Math.min(1, 100 / size.width, 72 / size.height);
        result.thumbnail = image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' }).toDataURL();
      }
    }
    return result;
  }
  register(paths) {
    if (!Array.isArray(paths) || !paths.length || paths.length > 16) throw new Error('한 번에 파일 1~16개를 등록할 수 있습니다.');
    return paths.map(file => {
      if (typeof file !== 'string' || !path.isAbsolute(file) || file.length > 4096 || !fs.statSync(file).isFile()) throw new Error('존재하는 파일을 선택해주세요.');
      const resolved = fs.realpathSync(file), size = fs.statSync(resolved).size;
      const kind = imageExtensions.has(path.extname(resolved).toLowerCase()) ? 'image' : 'file';
      if (kind === 'image' && size > maxImageBytes) throw new Error('이미지는 20MB까지 첨부할 수 있습니다.');
      if (kind === 'image' && nativeImage.createFromPath(resolved).isEmpty()) throw new Error('이미지를 읽을 수 없습니다. PNG 또는 JPEG 파일을 선택해주세요.');
      return this.save({ id: crypto.randomUUID(), name: path.basename(file), path: resolved, kind, size });
    });
  }
  pastedText(text) {
    if (typeof text !== 'string' || !text || Buffer.byteLength(text, 'utf8') > maxTextBytes) throw new Error('붙여넣는 텍스트는 4MB까지 저장할 수 있습니다.');
    const id = crypto.randomUUID(), file = path.join(this.directory, id + '.txt');
    fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' });
    return this.save({ id, kind: 'text', name: '붙여넣은 텍스트', path: file, size: Buffer.byteLength(text, 'utf8'), characters: text.length });
  }
  pastedImage(bytes) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxImageBytes) throw new Error('이미지는 20MB까지 첨부할 수 있습니다.');
    const image = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (image.isEmpty()) throw new Error('클립보드 이미지를 읽을 수 없습니다.');
    const id = crypto.randomUUID(), file = path.join(this.directory, id + '.png');
    const png = image.toPNG();
    if (png.length > maxImageBytes) throw new Error('변환된 이미지가 20MB를 초과합니다.');
    fs.writeFileSync(file, png, { flag: 'wx' });
    return this.save({ id, kind: 'image', name: '붙여넣은 이미지.png', path: file, size: png.length });
  }
  resolve(items = []) {
    if (!Array.isArray(items) || items.length > 16) throw new Error('첨부는 최대 16개까지 보낼 수 있습니다.');
    return items.map(item => ({ ...this.get(typeof item === 'string' ? item : item?.id) }));
  }
  preview(id) {
    const item = this.get(id);
    if (item.kind === 'image') {
      if (fs.statSync(item.path).size > maxImageBytes) throw new Error('이미지가 20MB를 초과합니다.');
      const image = nativeImage.createFromPath(item.path);
      if (image.isEmpty()) throw new Error('이미지를 읽을 수 없습니다.');
      const size = image.getSize();
      return { ...item, image: (size.width > 1600 ? image.resize({ width: 1600 }) : image).toDataURL() };
    }
    if (item.kind === 'text') {
      const file = containedFile(this.directory, item.path);
      if (!file || fs.statSync(file).size > maxTextBytes) throw new Error('임시 텍스트 경로를 확인해주세요.');
      const text = fs.readFileSync(file, 'utf8');
      return { ...item, text: text.slice(0, 30000), truncated: text.length > 30000 };
    }
    if (textExtensions.has(path.extname(item.path).toLowerCase()) && fs.statSync(item.path).size <= maxTextBytes) {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(item.path));
        if (!text.includes('\0')) return { ...item, text: text.slice(0, 30000), truncated: text.length > 30000 };
      } catch {}
    }
    return { ...item };
  }
}
module.exports = { ChatAttachments };
