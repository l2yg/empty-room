const { ipcRenderer } = require('electron');

let demonstration=null;
function stopDemonstration(){if(!demonstration)return;const current=demonstration;demonstration=null;clearTimeout(current.timer);ipcRenderer.send('room:browser-demo-event',{token:current.token,kind:'ended'});}
ipcRenderer.on('room:browser-vault-demo-start',(_event,data)=>{
  if(demonstration||window!==window.top||!['http:','https:'].includes(location.protocol)||document.readyState==='loading'){reply(data.id,{ok:false});return;}
  demonstration={token:data.token,timer:setTimeout(stopDemonstration,120000)};reply(data.id,{ok:true});
});
ipcRenderer.on('room:browser-vault-demo-stop',(_event,data)=>{if(demonstration?.token===data.token)stopDemonstration();});
function recordDemonstration(event){
  if(!demonstration||!event.isTrusted)return;
  try{
    const element=event.composedPath().find(value=>value instanceof Element&&value.matches('button,a,input,select,textarea,[role="button"],[role="link"]'));
    if(!element||element.closest('[contenteditable="true"]')||['password','hidden'].includes(element.type)||/password|one-time-code|cc-|transaction/i.test(element.getAttribute('autocomplete')||''))return;
    const text=element.getAttribute('aria-label')||[...(element.labels||[])].slice(0,4).map(label=>(label.textContent||'').slice(0,200)).join(' ')||(['BUTTON','A'].includes(element.tagName)?element.textContent:'')||element.tagName.toLowerCase();
    const label=text.slice(0,800).replace(/\s+/g,' ').trim().slice(0,180);
    if(!label||/비밀번호|인증번호|보안코드|password|https?:\/\/|[A-Za-z0-9_-]{40,}/i.test(label))return;
    ipcRenderer.send('room:browser-demo-event',{token:demonstration.token,kind:event.type,label});
  }catch{}
}
document.addEventListener('click',recordDemonstration,{capture:true});document.addEventListener('change',recordDemonstration,{capture:true});window.addEventListener('pagehide',stopDemonstration);

let target = null;
function reply(id, result) { ipcRenderer.send('room:browser-vault-reply', { id, ...result }); }
ipcRenderer.on('room:browser-vault-target', (_event, data) => {
  const el = document.activeElement;
  target = null;
  if (location.protocol !== 'https:' || !(el instanceof HTMLInputElement) || el.disabled || el.readOnly || !['password','text','email','tel'].includes(el.type)) { reply(data.id, { ok: false }); return; }
  target = { el, origin: location.origin, token: data.token, expires: Date.now() + 120000 };
  reply(data.id, { ok: true, origin: location.origin, type: el.type });
});
ipcRenderer.on('room:browser-vault-fill', (_event, data) => {
  const selected = target;target = null;
  try {
    if (!selected || selected.token !== data.token || selected.expires < Date.now() || selected.origin !== data.origin || location.origin !== data.origin || !selected.el.isConnected || document.activeElement !== selected.el || selected.el.disabled || selected.el.readOnly || typeof data.value !== 'string' || !data.value || data.value.length > 16000) throw new Error();
    const el = selected.el;
    const allowed = data.field === 'value' ? el.type === 'password' : data.field === 'account' ? ['text','email','tel'].includes(el.type) : ['cardNumber','cardholder','expiry'].includes(data.field) && ['text','tel'].includes(el.type);
    if (!allowed) throw new Error();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, data.value);
    el.dispatchEvent(new Event('input', { bubbles: true }));el.dispatchEvent(new Event('change', { bubbles: true }));
    reply(data.id, { ok: true });
  } catch { reply(data.id, { ok: false }); }
  finally { data.value = null; }
});
