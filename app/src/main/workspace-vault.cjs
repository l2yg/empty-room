const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {withLocalStoreLock,inspectLocalStoreLock,recoverLocalStoreLock}=require('./local-store-lock.cjs');

function nextRevision(item) {
  const revision = item.revision ?? 1;
  if (!Number.isSafeInteger(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER) throw new Error('비밀 항목의 변경 버전 한도에 도달했습니다. 변경하거나 일회성 입력을 수행하지 않았습니다.');
  return revision + 1;
}
function allowedOrigins(values) {
  if (!Array.isArray(values) || values.length > 20) throw new Error('허용 사이트는 HTTPS 출처를 최대 20개 지정해주세요.');
  return [...new Set(values.map(value => {
    if (typeof value !== 'string' || value.length > 300) throw new Error('허용 사이트를 확인해주세요.');
    let url;try { url = new URL(value); } catch { throw new Error('허용 사이트는 https://example.com 형식으로 입력해주세요.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.hostname.includes('*')) throw new Error('HTTPS 사이트의 출처만 허용합니다. 경로·인증 정보·와일드카드는 넣지 마세요.');
    return url.origin;
  }))];
}
function allowedTeams(values){
  if(!Array.isArray(values)||values.length>20||values.some(item=>!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).length!==2||!Object.hasOwn(item,'teamId')||!Object.hasOwn(item,'roles')||typeof item.teamId!=='string'||!/^[a-f0-9]{32}$/.test(item.teamId)||!Array.isArray(item.roles)||!item.roles.length||item.roles.length>2||item.roles.some(role=>!['member','admin'].includes(role))||new Set(item.roles).size!==item.roles.length)||new Set(values.map(item=>item.teamId)).size!==values.length)throw new Error('허용 팀과 멤버/관리자 역할을 중복 없이 최대 20개 지정해주세요.');
  return values.map(item=>({teamId:item.teamId,roles:[...item.roles].sort()})).sort((a,b)=>a.teamId.localeCompare(b.teamId));
}
function allowedTargets(values) {
  if (!Array.isArray(values) || values.length > 20 || values.some(item => !item || Object.keys(item).some(key => !['runId','workerId','turnId','expiresAt','singleUse','messageScope'].includes(key)) || !['runId','workerId'].every(key => typeof item[key] === 'string' && item[key].length > 0 && item[key].length <= 300) || item.singleUse !== undefined && (item.singleUse !== true || !item.turnId) || (item.turnId !== undefined || item.expiresAt !== undefined) && (typeof item.turnId !== 'string' || !/^[a-f0-9]{64}$/.test(item.turnId) || !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= 0))) throw new Error('사용을 허용할 작업 공간·에이전트와 임시 작업 범위를 확인해주세요.');
  for(const item of values)if(item.messageScope!==undefined&&(!item.turnId||typeof item.messageScope!=='string'||!/^[a-f0-9]{64}$/.test(item.messageScope)))throw new Error('현재 사용자 메시지의 임시 사용 범위를 확인해주세요.');
  return values.filter((item,index) => values.findIndex(value => value.runId === item.runId && value.workerId === item.workerId) === index).map(({runId,workerId,turnId,expiresAt,singleUse,messageScope}) => ({runId,workerId,...(turnId ? {turnId,expiresAt,...(singleUse ? {singleUse:true} : {}),...(messageScope ? {messageScope} : {})} : {})}));
}
function paymentValue(value) {
  if (!value || Object.keys(value).some(key => !['number','holder','expiry'].includes(key)) || typeof value.number !== 'string' || typeof value.holder !== 'string' || !value.holder.trim() || value.holder.length > 100 || typeof value.expiry !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value.expiry)) throw new Error('카드 번호·명의·유효기간을 확인해주세요. 보안코드는 저장하지 않습니다.');
  const number = value.number.replace(/[ -]/g, '');
  if (!/^\d{13,19}$/.test(number)) throw new Error('카드 번호 형식을 확인해주세요.');
  let sum = 0;
  for (let index=number.length-1,double=false;index>=0;index--,double=!double) { let digit=Number(number[index]);if(double){digit*=2;if(digit>9)digit-=9;}sum+=digit; }
  if (sum % 10 || /^0+$/.test(number)) throw new Error('카드 번호의 검사 숫자가 올바르지 않습니다.');
  const [year,month] = value.expiry.split('-').map(Number), now = new Date();
  if (year < now.getFullYear() || year === now.getFullYear() && month < now.getMonth()+1 || year > now.getFullYear()+20) throw new Error('카드 유효기간을 확인해주세요.');
  return { number, holder:value.holder.trim(), expiry:value.expiry };
}

class WorkspaceVault {
  constructor(app, safeStorage) {
    this.file = path.join(app.getPath('userData'), 'workspace-vault.json');
    this.auditFile = path.join(app.getPath('userData'), 'workspace-vault-audit.json');
    this.storage = safeStorage;
  }
  available() {
    return this.storage.isEncryptionAvailable() && (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(this.storage.getSelectedStorageBackend()));
  }
  teamPolicy(values){return allowedTeams(values);}
  async mutate(file, action) {
    return withLocalStoreLock(file,action);
  }
  lockRecovery(target) {
    if(!['items','audit','items-recovery','audit-recovery'].includes(target))throw new Error('복구할 저장소를 확인해주세요.');
    const file=target.startsWith('items')?this.file:this.auditFile;
    return {target,lock:inspectLocalStoreLock(file,target.endsWith('-recovery')?'.lock.recovery':'.lock')};
  }
  recoverLock(target,fingerprint) {
    if(!['items','audit','items-recovery','audit-recovery'].includes(target)||typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint))throw new Error('복구할 잠금을 다시 확인해주세요.');
    return recoverLocalStoreLock(target.startsWith('items')?this.file:this.auditFile,fingerprint,target.endsWith('-recovery')?'.lock.recovery':'.lock');
  }
  history() {
    if (!fs.existsSync(this.auditFile)) return [];
    try {
      if (fs.statSync(this.auditFile).size > 2 * 1024 * 1024) throw new Error();
      const records = JSON.parse(fs.readFileSync(this.auditFile, 'utf8'));
      if (!Array.isArray(records) || records.length > 500) throw new Error();
      const keys = ['id','itemId','label','field','runId','workerId','origin','status','createdAt','updatedAt'];
      for (const item of records) {
        if (!item || Object.keys(item).some(key => !keys.includes(key)) || !['pending','approved','canceled','failed','inserted','unknown'].includes(item.status) || !['account','value','cardNumber','cardholder','expiry'].includes(item.field) || !Number.isFinite(item.createdAt) || !Number.isFinite(item.updatedAt) || !['id','itemId','label','runId','workerId','origin'].every(key => typeof item[key] === 'string' && item[key].length <= 500)) throw new Error();
      }
      return records;
    } catch { throw new Error('비밀 사용 기록을 읽지 못했습니다. 기존 기록을 덮어쓰지 않습니다.'); }
  }
  writeAudit(records) {
    const temporary = this.auditFile + '.' + crypto.randomUUID() + '.tmp';
    try {
      const text = JSON.stringify(records.slice(-500));if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error();
      fs.mkdirSync(path.dirname(this.auditFile), { recursive: true });
      fs.writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, this.auditFile);
    } catch { throw new Error('비밀 사용 기록을 저장하지 못했습니다.'); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  beginUse(item, field, runId, workerId) {
    return this.mutate(this.auditFile, () => this.beginUseLocked(item, field, runId, workerId));
  }
  beginUseLocked(item, field, runId, workerId) {
    const records = this.history(), now = Date.now();
    const record = { id: crypto.randomUUID(), itemId: item.id, label: item.label, field, runId: runId.slice(0,500), workerId: workerId.slice(0,500), origin: '', status: 'pending', createdAt: now, updatedAt: now };
    this.writeAudit([...records, record]);return record.id;
  }
  updateUse(id, status, origin = '') {
    return this.mutate(this.auditFile, () => this.updateUseLocked(id, status, origin));
  }
  updateUseLocked(id, status, origin) {
    if (!['approved','canceled','failed','inserted','unknown'].includes(status)) throw new Error('비밀 사용 기록 상태를 확인해주세요.');
    const records = this.history(), record = records.find(item => item.id === id);
    if (!record) throw new Error('비밀 사용 기록을 찾지 못했습니다.');
    record.status = status;record.origin = origin.slice(0,500);record.updatedAt = Date.now();this.writeAudit(records);
  }
  read() {
    if (!fs.existsSync(this.file)) return [];
    try {
      if (fs.statSync(this.file).size > 2 * 1024 * 1024) throw new Error();
      const value = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (value.version !== 1 || !Array.isArray(value.items) || value.items.length > 100) throw new Error();
      const ids = new Set();
      for (const item of value.items) {
        if (!item || typeof item.id !== 'string' || !/^[\da-f-]{36}$/i.test(item.id) || ids.has(item.id) || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 100 || !['login', 'secret', 'payment'].includes(item.kind) || typeof item.encrypted !== 'string' || !item.encrypted.length || item.encrypted.length > 100000 || typeof item.updatedAt !== 'number' || !Number.isFinite(item.updatedAt)) throw new Error();
        ids.add(item.id);
        allowedOrigins(item.allowedOrigins || []);
        allowedTargets(item.allowedTargets || []);
        allowedTeams(item.allowedTeams || []);
        if (item.revision !== undefined && (!Number.isSafeInteger(item.revision) || item.revision < 1)) throw new Error();
      }
      return value.items;
    } catch { throw new Error('비밀 저장소를 읽지 못했습니다. 기존 파일은 덮어쓰지 않습니다.'); }
  }
  write(items) {
    const text = JSON.stringify({ version: 1, items });
    if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error('비밀 저장소 크기 한도에 도달했습니다.');
    const temporary = this.file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } catch { throw new Error('비밀 저장소를 저장하지 못했습니다. 기존 항목을 확인한 뒤 다시 시도하세요.'); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  list() {
    return { available: this.available(), items: this.read().map(({ id, label, kind, updatedAt, allowedOrigins: origins = [], allowedTargets: targets = [], allowedTeams: teams = [], revision = 1 }) => ({ id, label, kind, updatedAt, allowedOrigins: origins, allowedTargets: targets, allowedTeams:allowedTeams(teams), revision })).sort((a,b) => b.updatedAt-a.updatedAt) };
  }
  save(params) {
    return this.mutate(this.file, () => this.saveLocked(params));
  }
  saveLocked(params) {
    if (!this.available()) throw new Error('운영체제의 안전한 암호화를 사용할 수 없어 저장하지 않았습니다.');
    if (typeof params?.label !== 'string' || !params.label.trim() || params.label.length > 100 || !['login', 'secret', 'payment'].includes(params.kind) || params.kind !== 'payment' && (typeof params.value !== 'string' || !params.value || params.value.length > 16000) || typeof (params.account ?? '') !== 'string' || (params.account || '').length > 1000) throw new Error('이름·유형·계정과 비밀 값을 확인해주세요.');
    const payload = params.kind === 'payment' ? {payment:paymentValue(params.payment)} : {account:params.account || '',value:params.value};
    const items = this.read(), existing = params.id ? items.find(item => item.id === params.id) : null;
    if (params.id && !existing) throw new Error('저장된 비밀 항목을 찾지 못했습니다.');
    if (existing && params.expectedRevision !== (existing.revision || 1)) throw new Error('비밀 항목이 변경됐습니다. 목록을 새로 연 뒤 다시 입력해주세요.');
    if (!existing && items.length >= 100) throw new Error('비밀 항목은 최대 100개 저장할 수 있습니다.');
    const origins = allowedOrigins(params.allowedOrigins ?? existing?.allowedOrigins ?? []);
    const targets = allowedTargets(params.allowedTargets ?? existing?.allowedTargets ?? []);
    const teams = allowedTeams(params.allowedTeams ?? existing?.allowedTeams ?? []);
    const revision = existing ? nextRevision(existing) : 1;
    let encrypted;
    try { encrypted = this.storage.encryptString(JSON.stringify(payload)).toString('base64'); }
    catch { throw new Error('운영체제 암호화에 실패해 저장하지 않았습니다.'); }
    if (encrypted.length > 100000) throw new Error('암호화한 항목이 저장 한도를 넘었습니다. 비밀 값의 크기를 줄여주세요.');
    const item = { id: existing?.id || crypto.randomUUID(), label: params.label.trim(), kind: params.kind, encrypted, allowedOrigins: origins, allowedTargets: targets, allowedTeams:teams, revision, updatedAt: Date.now() };
    this.write(existing ? items.map(value => value.id === item.id ? item : value) : [...items,item]);
    return { id: item.id, label: item.label, kind: item.kind, updatedAt: item.updatedAt, allowedOrigins: origins, allowedTargets: targets, allowedTeams:teams, revision: item.revision };
  }
  delete(id, expectedRevision) {
    return this.mutate(this.file, () => this.deleteLocked(id, expectedRevision));
  }
  deleteLocked(id, expectedRevision) {
    const items = this.read(), item = items.find(item => item.id === id);if (!item) throw new Error('저장된 비밀 항목을 찾지 못했습니다.');
    if (expectedRevision !== (item.revision || 1)) throw new Error('비밀 항목이 변경됐습니다. 목록을 새로 확인한 뒤 삭제해주세요.');
    this.write(items.filter(item => item.id !== id));return {};
  }
  scope(params) {
    return this.mutate(this.file, () => this.scopeLocked(params));
  }
  scopeLocked(params) {
    const items = this.read(), item = items.find(item => item.id === params?.id);
    if (!item || params.expectedRevision !== (item.revision || 1)) throw new Error('비밀 항목이 변경됐습니다. 목록을 다시 확인해주세요.');
    const revision = nextRevision(item);
    item.allowedOrigins = allowedOrigins(params.allowedOrigins);item.allowedTargets = allowedTargets(params.allowedTargets);item.revision = revision;item.updatedAt = Date.now();
    item.allowedTeams=allowedTeams(params.allowedTeams??item.allowedTeams??[]);
    this.write(items);return { updated: true };
  }
  allowsTarget(item,runId,workerId,turnId,messageScope) {
    return allowedTargets(item.allowedTargets||[]).some(target=>target.runId===runId&&target.workerId===workerId&&(!target.turnId||target.turnId===turnId&&target.expiresAt>Date.now())&&(!target.messageScope||target.messageScope===messageScope));
  }
  useValue(id, expectedRevision, origin, field, runId, workerId, currentScope,verifyAuthority=null) {
    return this.mutate(this.file, async () => {
      if(verifyAuthority){const active=await verifyAuthority();if(typeof active==='function'&&!active())throw new Error('비밀 복호화 직전 요청 범위가 변경됐습니다.');}
      const {turnId,messageScope}=currentScope();
      return this.useValueLocked(id, expectedRevision, origin, field, runId, workerId, turnId, messageScope);
    });
  }
  useValueLocked(id, expectedRevision, origin, field, runId, workerId, turnId, messageScope) {
    if (!this.available()) throw new Error('운영체제 암호화를 사용할 수 없습니다.');
    const items = this.read(), item = items.find(item => item.id === id);
    if (!item || (item.revision || 1) !== expectedRevision) throw new Error('비밀 항목이 변경됐습니다. 목록을 다시 확인해주세요.');
    if (!['account','value','cardNumber','cardholder','expiry'].includes(field) || !allowedOrigins(item.allowedOrigins || []).includes(origin)) throw new Error('이 사이트에서 사용할 수 없는 비밀 항목입니다.');
    if (!this.allowsTarget(item,runId,workerId,turnId,messageScope)) throw new Error('이 작업에서 사용할 수 없거나 임시 사용 범위가 만료된 비밀 항목입니다.');
    if (item.allowedTargets.some(target => target.runId === runId && target.workerId === workerId && target.singleUse)) {
      const revision = nextRevision(item);
      item.allowedTargets = item.allowedTargets.filter(target => target.runId !== runId || target.workerId !== workerId);
      item.revision = revision;item.updatedAt = Date.now();
      this.write(items);
    }
    try {
      const plain = JSON.parse(this.storage.decryptString(Buffer.from(item.encrypted, 'base64')));
      if (['cardNumber','cardholder','expiry'].includes(field)) {
        if (item.kind !== 'payment') throw new Error();
        const payment = paymentValue(plain.payment);
        return field === 'cardNumber' ? payment.number : field === 'cardholder' ? payment.holder : payment.expiry.slice(5) + '/' + payment.expiry.slice(2,4);
      }
      const value = plain[field];
      if (typeof value !== 'string' || !value || value.length > 16000 || field === 'account' && item.kind !== 'login') throw new Error();
      return value;
    } catch { throw new Error('비밀 항목을 복호화하거나 선택한 값을 사용할 수 없습니다.'); }
  }
}
module.exports = { WorkspaceVault };
