function captureToolResult(result, attachments) {
  const files = [], sections = [], warnings = [];
  let bytes = 0, textCharacters = 0, textTruncated = false, incomplete = false;
  const warn = text => { incomplete = true; if (!warnings.includes(text)) warnings.push(text); };
  const addText = text => {
    const remaining = Math.max(0, 4 * 1024 * 1024 - textCharacters);
    if (text.length > remaining) textTruncated = true;
    const part = text.slice(0, remaining);
    if (part) { sections.push(part); textCharacters += part.length; }
  };
  const keep = create => {
    if (files.length >= 16) { warn('도구 결과 파일은 한 번에 16개까지 보관합니다.'); return; }
    try { files.push(create()); } catch { warn('일부 도구 결과 파일을 보관하지 못했습니다.'); }
  };
  const decode = value => {
    if (typeof value !== 'string' || !value.length || value.length > 28 * 1024 * 1024 || value.length % 4 !== 0) throw new Error('invalid data');
    const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
    const data = value.slice(0, value.length - padding);
    if (/[^A-Za-z0-9+/]/.test(data) || bytes + value.length / 4 * 3 - padding > 24 * 1024 * 1024) throw new Error('invalid data');
    const buffer = Buffer.from(value, 'base64');
    if (!buffer.length || buffer.toString('base64') !== value) throw new Error('invalid data');
    bytes += buffer.length;
    if (bytes > 24 * 1024 * 1024) throw new Error('result too large');
    return buffer;
  };
  for (const content of (Array.isArray(result?.content) ? result.content : []).slice(0, 100)) {
    if (!content || typeof content !== 'object') continue;
    if (['text','inputText'].includes(content.type) && typeof content.text === 'string') addText(content.text);
    else if (['inputImage','inputAudio'].includes(content.type)) {
      const image = content.type === 'inputImage', value = image ? content.imageUrl : content.audioUrl;
      if (typeof value !== 'string' || value.length > 28 * 1024 * 1024 + 100) { warn('이미지/오디오 데이터가 없거나 보관 한도를 넘었습니다.'); continue; }
      const separator = value.indexOf(',');
      const header = separator >= 0 && separator < 100 ? value.slice(0,separator) : '';
      const match = (image ? /^data:(image\/(?:png|jpeg|webp|gif|bmp));base64$/i : /^data:(audio\/(?:mpeg|wav|ogg|webm|mp4|flac));base64$/i).exec(header);
      if (!match) { warn('직접 포함된 지원 형식의 이미지/오디오만 보관합니다. 외부 주소는 자동으로 열지 않았습니다.'); continue; }
      keep(() => image ? attachments.pastedImage(decode(value.slice(separator + 1))) : attachments.toolResource(decode(value.slice(separator + 1)),match[1]));
    }
    else if (content.type === 'image') {
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'].includes(content.mimeType)) { warn('지원하지 않는 이미지 형식은 보관하지 않았습니다.'); continue; }
      keep(() => attachments.pastedImage(decode(content.data)));
    } else if (content.type === 'audio') {
      const mime = typeof content.mimeType === 'string' && content.mimeType.length <= 200 ? content.mimeType.split(';',1)[0].trim().toLowerCase() : '';
      if (!['audio/mpeg','audio/wav','audio/ogg','audio/webm','audio/mp4','audio/flac'].includes(mime)) { warn('지원하지 않는 오디오 형식은 보관하지 않았습니다.'); continue; }
      keep(() => attachments.toolResource(decode(content.data),mime));
    } else if (content.type === 'resource' && content.resource) {
      const resource = content.resource;
      if (typeof resource.uri === 'string') addText('리소스: ' + resource.uri.slice(0, 4096));
      if (typeof resource.text === 'string') {
        const complete = resource.text.length <= 4 * 1024 * 1024 - textCharacters && Buffer.byteLength(resource.text,'utf8') <= 4 * 1024 * 1024;
        addText(resource.text);
        if (complete && resource.text) keep(() => attachments.pastedText(resource.text));
        else if (!complete) warn('텍스트 수집 한도를 넘어 리소스 원문 파일을 보관하지 못했습니다.');
      }
      else if (typeof resource.blob === 'string' && ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'].includes(resource.mimeType)) keep(() => attachments.pastedImage(decode(resource.blob)));
      else if (typeof resource.blob === 'string') keep(() => attachments.toolResource(decode(resource.blob),resource.mimeType));
      else warn('직접 포함된 데이터가 없어 리소스 파일을 보관하지 않았습니다.');
    } else if (content.type === 'resource_link') {
      addText('리소스 링크: ' + String(content.name || '').slice(0, 500) + '\n' + String(content.uri || '').slice(0, 4096));
    } else warn('지원하지 않는 도구 결과 형식이 있습니다.');
  }
  if (Array.isArray(result?.content) && result.content.length > 100) warn('도구 결과의 처음 100개 항목만 처리했습니다.');
  if (!sections.length && result?.structuredContent !== undefined) addText(JSON.stringify(result.structuredContent, null, 2) || '');
  const text = sections.join('\n\n');
  if (text.length > 100000) {
    if (!textTruncated && Buffer.byteLength(text, 'utf8') <= 4 * 1024 * 1024) keep(() => attachments.pastedText(text));
    else warn('전체 텍스트가 4MB를 넘어 원문 파일로 보관하지 못했습니다.');
    warn('화면에는 처음 100,000자만 표시합니다.');
  }
  if (files.length) warnings.push('도구 결과 파일 ' + files.length + '개를 첨부로 준비했습니다. 보관함 연결 결과는 실행 기록에 표시합니다.');
  return { body: text.slice(0, 100000) + (warnings.length ? '\n\n' + warnings.join('\n') : ''), attachments: files, incomplete };
}
module.exports = { captureToolResult };
