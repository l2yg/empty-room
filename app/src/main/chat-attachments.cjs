const { nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const { performance } = require('node:perf_hooks');
const { containedFile } = require('./local-files.cjs');
const { mediaPreview } = require('./workspace-media.cjs');

const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const textExtensions = new Set(['.txt', '.md', '.json', '.csv', '.tsv', '.log', '.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.css', '.html', '.xml', '.yaml', '.yml', '.toml', '.sql']);
const maxImageBytes = 20 * 1024 * 1024;
const maxTextBytes = 4 * 1024 * 1024;
const maxTextReadBytes = 64 * 1024 * 1024;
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
  metadata(id) {
    const item = this.items.get(id);
    if (!item) throw new Error('등록된 첨부 파일을 찾을 수 없습니다.');
    return { ...item };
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
  audioMemo(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes.length > 16 * 1024 * 1024 || !Buffer.from(bytes.subarray(0,4)).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))) throw new Error('WebM 음성 메모는 16MB까지 저장할 수 있습니다.');
    const id = crypto.randomUUID(), file = path.join(this.directory, id + '.weba');
    fs.writeFileSync(file, bytes, { flag: 'wx' });
    return this.save({ id, kind: 'file', name: '음성 메모 ' + new Date().toISOString().replace(/[:.]/g,'-') + '.weba', path: file, size: bytes.length });
  }
  toolResource(bytes, mimeType) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxImageBytes) throw new Error('도구 리소스는 20MB까지 보관할 수 있습니다.');
    const extensions = { 'application/pdf':'.pdf', 'application/json':'.json', 'text/plain':'.txt', 'text/markdown':'.md', 'text/csv':'.csv', 'text/tab-separated-values':'.tsv', 'audio/mpeg':'.mp3', 'audio/wav':'.wav', 'audio/ogg':'.ogg', 'audio/webm':'.weba', 'audio/mp4':'.m4a', 'audio/flac':'.flac', 'video/mp4':'.mp4', 'video/webm':'.webm', 'video/ogg':'.ogv', 'application/zip':'.zip' };
    const mime = typeof mimeType === 'string' ? mimeType.split(';',1)[0].trim().toLowerCase() : '';
    const extension = Object.hasOwn(extensions,mime) ? extensions[mime] : '.bin';
    const id = crypto.randomUUID(), file = path.join(this.directory,id + extension);
    fs.writeFileSync(file,bytes,{ flag:'wx' });
    return this.save({ id, kind:'file', name:'도구 리소스' + extension, path:file, size:bytes.length });
  }
  resolve(items = []) {
    if (!Array.isArray(items) || items.length > 16) throw new Error('첨부는 최대 16개까지 보낼 수 있습니다.');
    return items.map(item => ({ ...this.get(typeof item === 'string' ? item : item?.id) }));
  }
  readForModel(id, options = {}) {
    const item = this.get(id);
    if (item.kind !== 'image') return this.readText(id,options);
    if ((options.offset ?? 0) !== 0) throw new Error('이미지에는 텍스트 읽기 위치를 지정하지 마세요.');
    const descriptor = fs.openSync(item.path,'r');let data;
    try {
      const before = fs.fstatSync(descriptor);
      if (!before.isFile() || before.size > maxImageBytes) throw new Error('이미지는 20MB까지 읽을 수 있습니다.');
      const buffer = Buffer.alloc(before.size + 1);let length = 0;
      while (length < buffer.length) {
        const read = fs.readSync(descriptor,buffer,length,buffer.length-length,null);
        if (!read) break;
        length += read;
      }
      const after = fs.fstatSync(descriptor);
      if (length > maxImageBytes || length !== after.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('읽는 동안 이미지가 변경됐습니다. 다시 읽어주세요.');
      data = buffer.subarray(0,length);
    } finally { fs.closeSync(descriptor); }
    const revision = crypto.createHash('sha256').update(data).digest('hex');
    if (options.revision !== undefined && options.revision !== revision) throw new Error('이미지 내용이 변경됐습니다. 버전 없이 다시 읽어주세요.');
    const image = nativeImage.createFromBuffer(data);
    if (image.isEmpty()) throw new Error('등록된 이미지를 읽을 수 없습니다.');
    const size = image.getSize(),scale = Math.min(1,1600/size.width,1600/size.height);
    const preview = scale < 1 ? image.resize({width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale)),quality:'good'}) : image;
    const png = preview.toPNG();
    if (png.length > maxTextBytes) throw new Error('모델에 전달할 이미지가 4MiB를 초과합니다. 더 작은 이미지로 등록해주세요.');
    return { id:item.id,path:item.path,supported:true,image:'data:image/png;base64,'+png.toString('base64'),revision,width:preview.getSize().width,height:preview.getSize().height,resized:scale<1 };
  }
  async readText(id, { offset = 0, revision, active = () => true } = {}) {
    if (!Number.isInteger(offset) || offset < 0 || offset > maxTextReadBytes) throw new Error('텍스트 읽기 위치를 확인해주세요.');
    if (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))) throw new Error('파일 내용 버전을 확인해주세요.');
    if (offset > 0 && revision === undefined) throw new Error('이전 구간에서 반환한 파일 내용 버전을 함께 보내주세요.');
    const item = this.get(id);
    if (item.kind !== 'text' && !textExtensions.has(path.extname(item.path).toLowerCase())) return { id:item.id, path:item.path, supported:false };
    const file = item.kind === 'text' ? containedFile(this.directory,item.path) : item.path;
    if (!file) throw new Error('등록된 텍스트 경로를 확인해주세요.');
    if (!active()) throw new Error('텍스트 읽기 요청이 만료됐습니다.');
    const decoder = new TextDecoder('utf-8',{fatal:true}),hash = crypto.createHash('sha256'),buffer = Buffer.alloc(256*1024),parts=[];
    const captureStart=Math.max(0,offset-1),captureEnd=offset+12001,deadline=performance.now()+30000;
    let length=0,characters=0;
    const collect=text=>{
      if(text.includes('\0'))throw new Error('바이너리 데이터가 포함된 파일은 텍스트로 읽지 않습니다.');
      const start=Math.max(0,captureStart-characters),end=Math.min(text.length,captureEnd-characters);
      if(end>start)parts.push(text.slice(start,end));
      characters+=text.length;
    };
    const pathBefore=await fs.promises.stat(file,{bigint:true});
    const descriptor = await fs.promises.open(file,'r');
    try {
      const before = await descriptor.stat({bigint:true});
      if(before.dev!==pathBefore.dev||before.ino!==pathBefore.ino)throw new Error('파일을 여는 동안 원본이 교체됐습니다. 첫 구간부터 다시 읽어주세요.');
      if (!before.isFile() || before.size > BigInt(maxTextReadBytes)) throw new Error('모델용 텍스트 파일 읽기는 64MiB까지 지원합니다.');
      while (true) {
        if(!active())throw new Error('텍스트 읽기 요청이 만료됐습니다.');
        if(performance.now()>deadline)throw new Error('텍스트 읽기 시간이 초과됐습니다. 파일을 나눠서 다시 읽어주세요.');
        const {bytesRead}=await descriptor.read(buffer,0,buffer.length,null);
        if(!active())throw new Error('텍스트 읽기 요청이 만료됐습니다.');
        if(performance.now()>deadline)throw new Error('텍스트 읽기 시간이 초과됐습니다. 파일을 나눠서 다시 읽어주세요.');
        if(!bytesRead)break;
        length+=bytesRead;
        if(length>maxTextReadBytes)throw new Error('텍스트 파일이 64MiB를 넘었거나 읽는 동안 커졌습니다.');
        const data=buffer.subarray(0,bytesRead);hash.update(data);
        let text;try{text=decoder.decode(data,{stream:true});}catch{throw new Error('UTF-8 텍스트 파일만 읽을 수 있습니다.');}
        collect(text);
      }
      let tail;try{tail=decoder.decode();}catch{throw new Error('UTF-8 텍스트 파일의 끝 문자가 잘렸습니다.');}collect(tail);
      const after = await descriptor.stat({bigint:true});
      const pathAfter=await fs.promises.stat(file,{bigint:true});
      if(BigInt(length)!==after.size||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs||after.dev!==pathAfter.dev||after.ino!==pathAfter.ino||after.size!==pathAfter.size||after.mtimeNs!==pathAfter.mtimeNs||after.ctimeNs!==pathAfter.ctimeNs)throw new Error('읽는 동안 파일이 변경되거나 교체됐습니다. 첫 구간부터 다시 읽어주세요.');
      if(!active())throw new Error('텍스트 읽기 요청이 만료됐습니다.');
    } finally { await descriptor.close(); }
    const fingerprint = hash.digest('hex');
    if (revision !== undefined && revision !== fingerprint) throw new Error('이전 구간 이후 파일 내용이 변경됐습니다. 첫 구간부터 다시 읽어주세요.');
    const text=parts.join(''),start=offset-captureStart;
    if(offset>characters||offset>0&&/[\uD800-\uDBFF]/.test(text[start-1])&&/[\uDC00-\uDFFF]/.test(text[start]||''))throw new Error('텍스트 구간의 시작 위치를 확인해주세요.');
    let end=Math.min(offset+12000,characters);
    if(end<characters&&/[\uD800-\uDBFF]/.test(text[start+end-offset-1]))end--;
    return {id:item.id,path:item.path,supported:true,text:text.slice(start,start+end-offset),revision:fingerprint,totalCharacters:characters,nextOffset:end<characters?end:null};
  }
  preview(id) {
    const item = this.get(id);
    const media = mediaPreview(item);
    if (media) return { ...item, media };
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
