const crypto = require('node:crypto');

const named = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
function endpoint(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) throw new Error('연결 주소를 확인해주세요.');
  let url;try { url = new URL(value); } catch { throw new Error('올바른 MCP 주소를 입력해주세요.'); }
  if (url.username || url.password || url.hash || url.search || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) throw new Error('HTTPS 또는 로컬 HTTP 주소를 사용하고 인증 정보·쿼리·조각은 넣지 마세요.');
  return url.href;
}
class WorkspaceMcpConfig {
  constructor() { this.tokens = new Map();this.saving = false; }
  async config(server) {
    let result;try { result = await server.request('config/read', { includeLayers: false }); }
    catch { throw new Error('실행 서버에서 MCP 설정을 읽지 못했습니다.'); }
    const values = result?.config?.mcp_servers ?? {};
    if (!object(values)) throw new Error('MCP 설정 형식을 확인할 수 없습니다.');
    return values;
  }
  async list(server) {
    const values = await this.config(server), now = Date.now();
    for (const [id,item] of this.tokens) if (item.expires < now || item.server !== server) this.tokens.delete(id);
    const items = Object.entries(values).slice(0,100).map(([name,value]) => {
      const source = object(value) ? value : {}, transport = typeof source.url === 'string' && !source.command ? 'http' : typeof source.command === 'string' && !source.url ? 'stdio' : 'unsupported';
      let url = '';try { url = endpoint(source.url); } catch {}
      const token = crypto.randomUUID();this.tokens.set(token, { name, server, fingerprint: JSON.stringify(source), expires: now + 600000 });
      return { name, transport, url, command: typeof source.command === 'string' ? source.command.slice(0,4096) : '', enabled: source.enabled !== false, hasArgs: Array.isArray(source.args) && source.args.length > 0, hiddenUrl: typeof source.url === 'string' && !url, editable: named(name) && transport !== 'unsupported', editToken: token };
    });
    while (this.tokens.size > 300) this.tokens.delete(this.tokens.keys().next().value);
    return { items, truncated: Object.keys(values).length > 100 };
  }
  async save(server, params) {
    if (this.saving) throw new Error('다른 연결 설정을 저장 중입니다.');
    if (!object(params) || Object.keys(params).some(key => !['name','transport','url','command','args','replaceArgs','enabled','editToken'].includes(key)) || !named(params.name) || !['http','stdio'].includes(params.transport) || typeof params.enabled !== 'boolean') throw new Error('연결 이름·방식·사용 여부를 확인해주세요.');
    this.saving = true;
    try {
      const values = await this.config(server), current = values[params.name], editing = !!params.editToken;
      if (editing) {
        const snapshot = this.tokens.get(params.editToken);
        if (!snapshot || snapshot.server !== server || snapshot.name !== params.name || snapshot.expires < Date.now() || !object(current) || snapshot.fingerprint !== JSON.stringify(current)) throw new Error('설정이 변경됐거나 편집 요청이 만료됐습니다. 목록을 새로 확인해주세요.');
        if ((params.transport === 'http' ? typeof current.url !== 'string' || !!current.command : typeof current.command !== 'string' || !!current.url)) throw new Error('기존 연결 방식은 바꿀 수 없습니다. 다른 이름으로 연결을 추가하세요.');
      } else if (Object.hasOwn(values,params.name)) throw new Error('같은 이름의 연결이 이미 있습니다. 기존 연결을 선택하거나 이름을 바꾸세요.');
      const edits = [], key = 'mcp_servers.' + params.name;
      const set = (field,value) => edits.push({ keyPath: key + '.' + field, value, mergeStrategy: 'upsert' });
      set('enabled',params.enabled);
      if (params.transport === 'http') {
        if (!editing || params.url) {
          const url = endpoint(params.url);
          if (editing && new URL(current.url).origin !== new URL(url).origin) throw new Error('다른 사이트로 바꾸려면 새 이름으로 연결을 추가하세요. 기존 인증 설정은 새 사이트로 옮기지 않습니다.');
          set('url',url);
        }
      } else {
        if (typeof params.command !== 'string' || !params.command.trim() || params.command.length > 4096 || /[\0\r\n]/.test(params.command)) throw new Error('MCP 실행 프로그램을 입력해주세요.');
        const replacing = !editing || params.replaceArgs === true;
        if (replacing && (!Array.isArray(params.args) || params.args.length > 100 || params.args.some(value => typeof value !== 'string' || value.length > 4000 || value.includes('\0')))) throw new Error('인수는 최대 100개의 문자열 JSON 배열로 입력해주세요.');
        if (editing && (params.command !== current.command || replacing && JSON.stringify(params.args) !== JSON.stringify(current.args || [])) && (current.env && Object.keys(current.env).length || current.env_vars?.length)) throw new Error('환경 설정이 있는 실행 프로그램/인수를 바꾸려면 새 이름으로 연결을 추가하세요. 기존 비밀 환경은 옮기지 않습니다.');
        set('command',params.command.trim());if (replacing) set('args',params.args);
      }
      try { await server.request('config/batchWrite',{ edits }); }
      catch { throw new Error('연결 설정 저장 결과를 확인하지 못했습니다. 다시 저장하기 전에 목록을 새로고침하세요.'); }
      if (editing) this.tokens.delete(params.editToken);
      return { saved: true };
    } finally { this.saving = false; }
  }
}
module.exports = { WorkspaceMcpConfig };
