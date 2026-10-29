(() => {
  const node=(tag,text)=>{const value=document.createElement(tag);if(text!==undefined)value.textContent=text;return value;};
  const button=(text,action)=>{const value=node('button',text);value.type='button';value.className='secondary-button';value.onclick=action;return value;};
  const dialog=node('dialog');dialog.className='routine-dialog';dialog.setAttribute('aria-labelledby','voice-title');const form=node('div');form.className='dialog-form';const title=node('h2','음성 메모');title.id='voice-title';
  const help=node('p','최대 2분·16MB를 녹음해 첨부합니다. 첨부 후 전송 버튼을 눌러야 대화에 전달됩니다. 자동 전사와 실시간 음성 대화는 아직 지원하지 않습니다.');help.className='field-help';
  const status=node('p','녹음 준비'),error=node('p');status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');
  const deviceLabel=node('label','마이크'),device=node('select'),preview=node('audio');deviceLabel.append(device);preview.controls=true;preview.hidden=true;preview.className='file-media';preview.setAttribute('aria-label','녹음한 음성 메모 미리 듣기');
  let previewUrl=null,deviceVersion=0;
  function clearPreview(){preview.pause();preview.removeAttribute('src');preview.load();preview.hidden=true;if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;}
  async function loadDevices(){const current=++deviceVersion,previous=device.value;try{const devices=await navigator.mediaDevices?.enumerateDevices();if(current!==deviceVersion||!dialog.open)return;const initial=node('option','기본 마이크');initial.value='';device.replaceChildren(initial);for(const [index,item]of (devices||[]).filter(item=>item.kind==='audioinput'&&item.deviceId).entries()){const option=node('option',item.label||'마이크 '+(index+1));option.value=item.deviceId;device.append(option);}if([...device.options].some(option=>option.value===previous))device.value=previous;else if(previous){const missing=node('option','선택한 마이크 · 연결 끊김');missing.value=previous;device.append(missing);device.value=previous;}}catch{if(current===deviceVersion&&dialog.open)error.textContent='마이크 목록을 읽지 못했습니다. 기본 마이크를 사용하거나 권한을 확인하세요.';}}
  let stream=null,recorder=null,chunks=[],size=0,timer=null,started=0,version=0,conversationId=null,pending=false,saving=false,discard=false,recorded=null;
  let audioContext=null,destination=null,inputNode=null,switching=false,switchVersion=0,activeDevice='';
  const tools=node('div');tools.className='dialog-actions';const start=button('녹음 시작',record),stop=button('녹음 중지',stopRecording),attach=button('첨부하기',save),close=button('취소',cancel);tools.append(start,stop,attach,close);form.append(title,help,status,error,tools);dialog.append(form);document.body.append(dialog);
  form.insertBefore(deviceLabel,status);form.insertBefore(preview,tools);
  function sync(){start.disabled=pending||saving||!!recorder;device.disabled=pending||saving||switching||!!recorder&&recorder.state!=='recording';stop.disabled=!recorder||recorder.state!=='recording';attach.disabled=saving||pending||!!recorder||!chunks.length;close.disabled=saving;}
  function release(){clearInterval(timer);timer=null;switchVersion++;switching=false;if(inputNode){inputNode.disconnect();inputNode=null;}if(stream){for(const track of stream.getTracks())track.stop();stream=null;}if(destination){for(const track of destination.stream.getTracks())track.stop();destination=null;}if(audioContext){audioContext.close().catch(()=>{});audioContext=null;}}
  function stopRecording(){if(recorder&&recorder.state!=='inactive')recorder.stop();release();sync();}
  function watchDevice(media,value,current){for(const track of media.getAudioTracks())track.addEventListener('ended',()=>{if(stream!==media||recorder!==value||current!==version)return;error.textContent='마이크 연결이 끊겨 녹음을 중지했습니다. 녹음된 부분을 확인하거나 다시 녹음하세요.';stopRecording();},{once:true});}
  device.onchange=async()=>{
    if(!recorder||recorder.state!=='recording'||switching)return;
    const current=version,change=++switchVersion,value=recorder,chosen=device.value,previous=activeDevice;
    switching=true;error.textContent='';sync();let media=null,next=null;
    try{
      media=await navigator.mediaDevices.getUserMedia({audio:chosen?{deviceId:{exact:chosen}}:true,video:false});
      if(current!==version||change!==switchVersion||!dialog.open||recorder!==value||value.state!=='recording')return;
      if(!media.getAudioTracks().some(track=>track.readyState==='live'))throw new Error('device unavailable');
      next=audioContext.createMediaStreamSource(media);next.connect(destination);
      const oldStream=stream,oldNode=inputNode;stream=media;inputNode=next;media=null;next=null;activeDevice=chosen;
      watchDevice(stream,value,current);oldNode?.disconnect();for(const track of oldStream?.getTracks()||[])track.stop();
    }catch{
      if(current===version&&change===switchVersion){device.value=previous;error.textContent='선택한 마이크로 전환하지 못했습니다. 기존 마이크 연결이 유지된 경우 녹음을 계속합니다.';}
    }finally{
      next?.disconnect();for(const track of media?.getTracks()||[])track.stop();
      if(current===version&&change===switchVersion){switching=false;sync();}
    }
  };
  async function record(){
    if(pending||saving||recorder)return;if(chunks.length&&!confirm('현재 녹음을 버리고 다시 녹음할까요?'))return;
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder||!window.AudioContext||!MediaRecorder.isTypeSupported('audio/webm;codecs=opus')){error.textContent='이 환경에서 WebM 음성 녹음을 지원하지 않습니다.';return;}
    const current=++version;clearPreview();pending=true;discard=false;chunks=[];size=0;recorded=null;error.textContent='';status.textContent='마이크 권한을 기다리는 중…';sync();
    try{
      audioContext=new AudioContext();await audioContext.resume();
      if(current!==version||!dialog.open)return;
      const media=await navigator.mediaDevices.getUserMedia({audio:device.value?{deviceId:{exact:device.value}}:true,video:false});
      if(current!==version||!dialog.open){for(const track of media.getTracks())track.stop();return;}
      if(!media.getAudioTracks().some(track=>track.readyState==='live')){for(const track of media.getTracks())track.stop();throw new Error('device unavailable');}
      stream=media;activeDevice=device.value;destination=audioContext.createMediaStreamDestination();inputNode=audioContext.createMediaStreamSource(media);inputNode.connect(destination);
      const value=new MediaRecorder(destination.stream,{mimeType:'audio/webm;codecs=opus',audioBitsPerSecond:64000});recorder=value;watchDevice(media,value,current);
      loadDevices();
      value.ondataavailable=event=>{if(current!==version||recorder!==value||discard||!event.data.size)return;if(size+event.data.size>16*1024*1024){discard=true;chunks=[];error.textContent='녹음이 16MB를 넘어 저장하지 않았습니다. 다시 녹음하세요.';stopRecording();return;}chunks.push(event.data);size+=event.data.size;};
      value.onerror=()=>{if(recorder!==value||current!==version)return;discard=true;chunks=[];error.textContent='녹음 장치 연결이 끊겼거나 녹음을 계속할 수 없습니다. 장치를 확인하고 다시 시작하세요.';stopRecording();};
      value.onstop=()=>{if(recorder!==value)return;release();recorder=null;if(discard)chunks=[];if(chunks.length&&dialog.open){clearPreview();previewUrl=URL.createObjectURL(new Blob(chunks,{type:'audio/webm'}));preview.src=previewUrl;preview.hidden=false;}status.textContent=chunks.length?'녹음 완료 · 미리 듣고 첨부하세요.':'녹음된 내용이 없습니다.';sync();};
      value.start(1000);started=Date.now();status.textContent='녹음 중 · 0초';timer=setInterval(()=>{const seconds=Math.floor((Date.now()-started)/1000);status.textContent='녹음 중 · '+seconds+'초'+(switching?' · 마이크 전환 중':'');if(seconds>=120)stopRecording();},250);
    }catch(reason){if(current!==version)return;release();recorder=null;error.textContent=reason.name==='NotAllowedError'?'마이크 접근이 거절됐습니다. 운영체제의 마이크 권한을 확인하세요.':reason.name==='NotFoundError'?'사용 가능한 마이크를 찾지 못했습니다.':'녹음을 시작하지 못했습니다. 마이크 연결과 권한을 확인하세요.';}
    finally{if(current===version){pending=false;sync();}}
  }
  async function save(){if(saving||pending||recorder||!chunks.length)return;if(document.querySelector('#composer').dataset.conversationId!==conversationId){error.textContent='녹음을 시작한 대화로 돌아온 뒤 첨부하세요.';return;}saving=true;sync();error.textContent='';try{recorded||=await window.room.attachments('audio',{bytes:new Uint8Array(await new Blob(chunks,{type:'audio/webm'}).arrayBuffer())});const detail={conversationId,file:recorded,accepted:false};window.dispatchEvent(new CustomEvent('workspace:voice-attach',{detail}));if(!detail.accepted)throw new Error('이 대화에 첨부할 수 없습니다. 첨부 개수와 대화 상태를 확인하세요.');chunks=[];recorded=null;dialog.close();}catch(reason){error.textContent=reason.message;}finally{saving=false;sync();}}
  function cancel(){if(saving)return;if((recorder||chunks.length)&&!confirm('녹음을 버리고 닫을까요?'))return;discard=true;version++;pending=false;stopRecording();chunks=[];recorded=null;dialog.close();}
  dialog.addEventListener('cancel',event=>{event.preventDefault();cancel();});dialog.addEventListener('close',()=>{discard=true;version++;pending=false;stopRecording();chunks=[];recorded=null;clearPreview();});window.addEventListener('pagehide',()=>{discard=true;version++;pending=false;stopRecording();clearPreview();});
  window.addEventListener('beforeunload',event=>{if(pending||recorder||chunks.length||saving){event.preventDefault();event.returnValue='';}});
  navigator.mediaDevices?.addEventListener('devicechange',()=>{if(dialog.open)loadDevices();});preview.addEventListener('error',()=>{if(previewUrl)error.textContent='녹음을 재생하지 못했습니다. 다시 녹음하거나 첨부 후 파일을 확인하세요.';});
  const open=button('음성 메모',()=>{conversationId=document.querySelector('#composer').dataset.conversationId;if(!conversationId)return;error.textContent='';status.textContent='녹음 준비';dialog.showModal();sync();loadDevices();});document.querySelector('.composer-tools').append(open);sync();
})();
