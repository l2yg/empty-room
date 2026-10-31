const crypto = require('node:crypto');

const named = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const fingerprint=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const simpleTransport=value=>object(value)&&Object.keys(value).every(key=>['enabled','url','command','args'].includes(key));
function endpoint(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) throw new Error('연결 주소를 확인해주세요.');
  let url;try { url = new URL(value); } catch { throw new Error('올바른 MCP 주소를 입력해주세요.'); }
  if (url.username || url.password || url.hash || url.search || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) throw new Error('HTTPS 또는 로컬 HTTP 주소를 사용하고 인증 정보·쿼리·조각은 넣지 마세요.');
  return url.href;
}
class WorkspaceMcpConfig {
  constructor() { this.tokens = new Map();this.saving = false;this.uncertain=false;this.writeVersion=0; }
  async config(server) {
    let result;try { result = await server.request('config/read', { includeLayers: false }); }
    catch { throw new Error('실행 서버에서 MCP 설정을 읽지 못했습니다.'); }
    const values = result?.config?.mcp_servers ?? {};
    if (!object(values)) throw new Error('MCP 설정 형식을 확인할 수 없습니다.');
    return values;
  }
  async list(server) {
    if(this.saving)throw new Error('연결 설정 저장이 끝난 뒤 목록을 다시 확인해주세요.');
    const version=this.writeVersion;
    const values = await this.config(server), now = Date.now();
    if(this.saving||version!==this.writeVersion)throw new Error('목록 조회 중 설정 저장이 시작됐습니다. 저장이 끝난 뒤 목록을 다시 확인해주세요.');
    this.uncertain=false;
    for (const [id,item] of this.tokens) if (item.expires < now || item.server !== server) this.tokens.delete(id);
    const items = Object.entries(values).slice(0,100).map(([name,value]) => {
      const source = object(value) ? value : {}, transport = typeof source.url === 'string' && !source.command ? 'http' : typeof source.command === 'string' && !source.url ? 'stdio' : 'unsupported';
      let url = '';try { url = endpoint(source.url); } catch {}
      const token = crypto.randomUUID();this.tokens.set(token, { name, server, fingerprint: fingerprint(source), expires: now + 600000 });
      return { name, transport, url, command: typeof source.command === 'string' ? source.command.slice(0,4096) : '', enabled: source.enabled !== false, hasArgs: Array.isArray(source.args) && source.args.length > 0, hiddenUrl: typeof source.url === 'string' && !url, editable: named(name) && transport !== 'unsupported', canReplaceTransport: simpleTransport(source)&&transport!=='unsupported'&&(transport!=='http'||!!url), editToken: token };
    });
    while (this.tokens.size > 300) this.tokens.delete(this.tokens.keys().next().value);
    return { items, truncated: Object.keys(values).length > 100 };
  }
  async writeAndInspect(server,edits){
    this.uncertain=true;this.writeVersion++;
    try{
      await server.request('config/batchWrite',{edits});
      const values=await this.config(server);
      for(const edit of edits){
        const parts=edit.keyPath.split('.'),actual=values[parts[1]];
        const matches=parts.length===2?object(actual)&&Object.keys(actual).length===Object.keys(edit.value).length&&Object.keys(edit.value).every(key=>JSON.stringify(actual[key])===JSON.stringify(edit.value[key])):object(actual)&&JSON.stringify(actual[parts[2]])===JSON.stringify(edit.value);
        if(!matches)throw new Error('effective config mismatch');
      }
      this.uncertain=false;return values;
    }catch{throw new Error('연결 설정 저장 결과가 미확인입니다. 자동 재저장하지 않고 추가 저장을 막습니다. 목록을 새로 읽고 실제 설정을 확인하세요.');}
  }
  async save(server, params) {
    if (this.saving) throw new Error('다른 연결 설정을 저장 중입니다.');
    if(this.uncertain)throw new Error('이전 연결 설정 저장 결과가 미확인입니다. 목록을 새로 확인한 뒤 저장하세요.');
    if (!object(params) || Object.keys(params).some(key => !['name','transport','url','command','args','replaceArgs','replaceTransport','enabled','editToken'].includes(key)) || !named(params.name) || !['http','stdio'].includes(params.transport) || typeof params.enabled !== 'boolean'||params.replaceTransport!==undefined&&typeof params.replaceTransport!=='boolean') throw new Error('연결 이름·방식·사용 여부를 확인해주세요.');
    this.saving = true;
    try {
      const values = await this.config(server), current = values[params.name], editing = !!params.editToken;
      if (editing) {
        const snapshot = this.tokens.get(params.editToken);
        if (!snapshot || snapshot.server !== server || snapshot.name !== params.name || snapshot.expires < Date.now() || !object(current) || snapshot.fingerprint !== fingerprint(current)) throw new Error('설정이 변경됐거나 편집 요청이 만료됐습니다. 목록을 새로 확인해주세요.');
        const changing=params.transport==='http'?typeof current.url!=='string'||!!current.command:typeof current.command!=='string'||!!current.url;
        if(changing){
          const supported=typeof current.url==='string'&&!current.command||typeof current.command==='string'&&!current.url;
          if(params.replaceTransport!==true||!simpleTransport(current)||!supported)throw new Error('인증·환경·추가 옵션이 없는 연결만 명시적으로 방식을 교체할 수 있습니다.');
          if(typeof current.url==='string')endpoint(current.url);
          if(params.enabled!==false)throw new Error('연결 방식을 바꿀 때는 사용 OFF로 저장하고 결과를 다시 확인하세요.');
          let replacement;
          if(params.transport==='http')replacement={enabled:false,url:endpoint(params.url)};
          else{
            if(typeof params.command!=='string'||!params.command.trim()||params.command.length>4096||/[\0\r\n]/.test(params.command)||params.replaceArgs!==true||!Array.isArray(params.args)||params.args.length>100||params.args.some(value=>typeof value!=='string'||value.length>4000||value.includes('\0')))throw new Error('방식 교체에는 실행 프로그램과 새 문자열 인수 배열을 지정하세요.');
            replacement={enabled:false,command:params.command.trim(),args:params.args};
          }
          const valuesAfter=await this.writeAndInspect(server,[{keyPath:'mcp_servers.'+params.name,value:replacement,mergeStrategy:'replace'}]);
          this.tokens.delete(params.editToken);
          const updated=valuesAfter[params.name];
          if(!simpleTransport(updated)||updated.enabled!==false||params.transport==='http'&&(updated.url!==replacement.url||updated.command!==undefined)||params.transport==='stdio'&&(updated.command!==replacement.command||updated.url!==undefined||JSON.stringify(updated.args)!==JSON.stringify(replacement.args)))throw new Error('교체 후 실제 연결 설정을 확인하지 못했습니다. 연결을 켜지 말고 목록과 설정 계층을 확인하세요.');
          return {saved:true,transportReplaced:true};
        }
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
      await this.writeAndInspect(server,edits);
      if (editing) this.tokens.delete(params.editToken);
      return { saved: true };
    } finally { this.saving = false; }
  }
}
module.exports = { WorkspaceMcpConfig };
