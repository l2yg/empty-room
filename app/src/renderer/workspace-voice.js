(() => {
  const node=(tag,text)=>{const value=document.createElement(tag);if(text!==undefined)value.textContent=text;return value;};
  const button=(text,action)=>{const value=node('button',text);value.type='button';value.className='secondary-button';value.onclick=action;return value;};
  const dialog=node('dialog');dialog.className='routine-dialog';dialog.setAttribute('aria-labelledby','voice-title');const form=node('div');form.className='dialog-form';const title=node('h2','음성 메모');title.id='voice-title';
  const help=node('p','최대 2분·16MB를 녹음해 첨부하거나 Windows에 설치된 음성 인식 엔진으로 전사합니다. 선택한 음성 파일은 최대 10분·16MB까지 2분씩 나누어 전사합니다. 전사문은 확인 후 작성창에 넣고 별도로 전송하세요. 실시간 음성 대화는 아직 지원하지 않습니다.');help.className='field-help';
  const status=node('p','녹음 준비'),error=node('p');status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');
  const deviceLabel=node('label','마이크'),device=node('select'),preview=node('audio');deviceLabel.append(device);preview.controls=true;preview.hidden=true;preview.className='file-media';preview.setAttribute('aria-label','녹음한 음성 메모 미리 듣기');
  let previewUrl=null,deviceVersion=0,sourceFile=null,fileCheck=null,pickerVersion=-1,wavSource=null;
  function releaseWave(){const source=wavSource;wavSource=null;if(source)window.room.request('workspace.speech.wav.release',{token:source.token}).catch(()=>{});}
  function clearPreview(resetReview=true){if(resetReview)reviewRecord=null;wavePlaying=null;preview.pause();preview.removeAttribute('src');preview.load();preview.hidden=true;if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;}
  async function loadDevices(){const current=++deviceVersion,previous=device.value;try{const devices=await navigator.mediaDevices?.enumerateDevices();if(current!==deviceVersion||!dialog.open)return;const initial=node('option','기본 마이크');initial.value='';device.replaceChildren(initial);for(const [index,item]of (devices||[]).filter(item=>item.kind==='audioinput'&&item.deviceId).entries()){const option=node('option',item.label||'마이크 '+(index+1));option.value=item.deviceId;device.append(option);}if([...device.options].some(option=>option.value===previous))device.value=previous;else if(previous){const missing=node('option','선택한 마이크 · 연결 끊김');missing.value=previous;device.append(missing);device.value=previous;}}catch{if(current===deviceVersion&&dialog.open)error.textContent='마이크 목록을 읽지 못했습니다. 기본 마이크를 사용하거나 권한을 확인하세요.';}}
  let stream=null,recorder=null,chunks=[],size=0,timer=null,started=0,version=0,conversationId=null,pending=false,saving=false,discard=false,recorded=null;
  let audioContext=null,destination=null,inputNode=null,switching=false,switchVersion=0,activeDevice='';
  const tools=node('div');tools.className='dialog-actions';const start=button('녹음 시작',record),stop=button('녹음 중지',stopRecording),attach=button('첨부하기',save),close=button('취소',cancel);tools.append(start,stop,attach,close);form.append(title,help,status,error,tools);dialog.append(form);document.body.append(dialog);
  form.insertBefore(deviceLabel,status);form.insertBefore(preview,tools);
  const speech=node('fieldset'),languageLabel=node('label','전사 언어'),language=node('select'),reviewLabel=node('label','전사문 확인'),review=node('textarea'),speechHint=node('p','언어 확인을 누르면 이 PC에 설치된 Windows 음성 인식 언어를 조회합니다. 앱은 외부 전사 API를 호출하지 않습니다. 인식 엔진과 언어 설치 여부에 따라 사용할 수 없거나 정확도가 다를 수 있습니다.');speechHint.className='field-help';review.rows=6;review.maxLength=20000;languageLabel.append(language);reviewLabel.append(review);
  let speechJob=null,speechVersion=0,speechBusy=false,inserted=false,speechProgress=null,speechConversion=null,speechTask=null,reviewRecord=null,reviewSaving=false;
  async function convertAudio(operation){
    if(speechConversion)throw new Error('이전 음성 변환이 끝날 때까지 기다려주세요.');
    const job={version:speechVersion};speechConversion=job;
    try{return await operation();}
    finally{if(speechConversion===job){speechConversion=null;if(job.version!==speechVersion&&!speechJob&&!speechTask){speechBusy=false;if(dialog.open)status.textContent='음성 변환 중단 정리가 끝났습니다. 기존 음성과 전사문은 유지합니다.';sync();}}}
  }
  const partial=node('details'),partialTitle=node('summary'),partialLabel=node('label','완료한 구간의 원문'),partialText=node('textarea'),usePartial=button('완료한 구간을 전사문에 반영',()=>{
    if(speechBusy||saving||!currentProgress()?.parts.length)return;if(review.value&&!confirm('현재 전사문을 완료한 구간의 결과로 바꿀까요?'))return;review.value=speechProgress.parts.join('\n');reviewRecord=null;inserted=false;status.textContent=speechProgress.parts.length===speechProgress.total?'전체 전사문을 다시 반영했습니다. 내용을 확인하세요.':'부분 전사문 반영 · 아직 전체 전사가 아닙니다. 내용을 확인하세요.';sync();
  });partialText.rows=4;partialText.readOnly=true;partialLabel.append(partialText);partial.append(partialTitle,node('p','완료한 구간은 이 PC에 보관합니다. 같은 원본 파일·언어·대화에서 다시 전사하면 보관한 다음 구간부터 이어갑니다. 원본 오디오는 새로 복사하지 않습니다.'),partialLabel,usePartial);
  function currentProgress(){return speechProgress?.input===(wavSource||sourceFile||chunks)&&speechProgress.culture===language.value?speechProgress:null;}
  function syncProgress(){syncReview();const progress=currentProgress(),incomplete=!!progress?.parts.length&&progress.parts.length<progress.total;partial.hidden=!progress?.parts.length;partialTitle.textContent='완료한 구간 '+(progress?.parts.length||0)+' / '+(progress?.total||0);const text=progress?.parts.join('\n')||'';if(partialText.value!==text)partialText.value=text;usePartial.disabled=speechBusy||saving||!progress?.parts.length;transcribe.textContent=incomplete?'이어서 로컬 전사':'로컬 전사';restartSpeech.hidden=!incomplete;restartSpeech.disabled=speechBusy||saving||pending||!!recorder;}
  language.onchange=()=>syncProgress();
  const restartSpeech=button('처음부터 다시 전사',()=>transcribeRecording(true));
  const fileInput=node('input');fileInput.type='file';fileInput.accept='audio/*,.weba';fileInput.hidden=true;form.append(fileInput);const chooseFile=button('음성 파일 선택',()=>{pickerVersion=version;fileInput.click();});fileInput.onchange=()=>{const file=fileInput.files?.[0];fileInput.value='';if(file&&dialog.open&&pickerVersion===version)loadAudioFile(file);};
  const speechActions=node('div');speechActions.className='dialog-actions';const languages=button('전사 언어 확인',loadLanguages),transcribe=button('로컬 전사',transcribeRecording),speechStop=button('음성 처리 중단',cancelSpeech),insert=button('작성창에 넣기',insertText);speechActions.append(chooseFile,languages,transcribe,speechStop,insert);speech.append(node('legend','로컬 전사'),speechHint,node('p','파일은 최대 10분·16MB까지 선택할 수 있습니다. 구간 경계의 단어는 결과를 확인하세요. 전체 처리가 끝난 뒤 전사문을 교체하며 실패/중단 시 이전 전사문을 유지합니다. 선택 원본은 변경하거나 자동 첨부하지 않습니다.'),languageLabel,speechActions,reviewLabel);form.insertBefore(speech,tools);review.oninput=()=>{inserted=false;sync();};
  speechActions.insertBefore(restartSpeech,speechStop);speech.append(partial);
  const chooseWave=button('긴 WAV 선택',async()=>{if(speechBusy||pending||saving||recorder)return;if((wavSource||sourceFile||chunks.length||review.value)&&!confirm('현재 음성과 전사문을 선택한 WAV로 바꿀까요? 읽기 실패 시 기존 내용을 유지합니다.'))return;const current=++speechVersion;speechBusy=true;error.textContent='';status.textContent='긴 WAV 선택 확인 중…';sync();try{const source=await window.room.request('workspace.speech.wav.select',{});if(current!==speechVersion||!dialog.open){if(source.selected)window.room.request('workspace.speech.wav.release',{token:source.token}).catch(()=>{});return;}if(source.selected){releaseWave();clearPreview();wavSource=source;sourceFile=null;chunks=[];recorded=null;review.value='';speechProgress=null;inserted=false;status.textContent='긴 WAV · '+source.name+' · '+Math.ceil(source.duration)+'초 · '+(source.floating?'IEEE 부동소수점':'정수 PCM')+' · 선택 시점의 오디오를 사용합니다.';}}catch(reason){if(current===speechVersion&&dialog.open)error.textContent=reason.message;}finally{if(current===speechVersion){speechBusy=false;sync();}}});speechActions.insertBefore(chooseWave,languages);speech.append(node('p','긴 WAV는 기본/확장 정수 PCM과 32비트 IEEE 부동소수점, 최대 64MiB·1시간을 지원합니다. 선택 시점의 오디오를 메모리에 보관해 2분씩 16kHz 모노로 변환·전사합니다. 전체 파일을 브라우저에서 디코딩하거나 디스크에 복사하지 않습니다. 실제 최대 길이는 파일 형식과 용량에 따라 다릅니다. 원본을 바꾸면 다시 선택하세요.'));
  const storedResults=node('details'),storedSummary=node('summary','이 PC에 보관한 전사 결과'),storedRows=node('div'),storedOpen=button('보관 결과 불러오기',loadStored);let storedBusy=false,storedVersion=0;storedResults.append(storedSummary,storedOpen,storedRows);speech.append(storedResults);
  const saveReview=button('편집본 보관',async()=>{
    if(!reviewRecord||speechBusy||saving||reviewSaving)return;
    const record=reviewRecord,text=review.value,target=conversationId;reviewSaving=true;saving=true;error.textContent='';sync();
    try{
      const item=await window.room.request('workspace.speech.draft.review',{conversationId:target,fingerprint:record.fingerprint,culture:record.culture,expectedRevision:record.revision,text});
      if(!dialog.open||target!==conversationId||reviewRecord!==record)return;
      reviewRecord=item;status.textContent='편집본을 이 PC에 보관했습니다. 인식 원문은 유지합니다.';
    }catch(reason){if(dialog.open&&target===conversationId&&reviewRecord===record)error.textContent=reason.message;}
    finally{reviewSaving=false;saving=false;sync();}
  });speechActions.append(saveReview);
  speech.append(node('p','보관한 결과를 전사문으로 불러오거나 전사를 마친 뒤 편집본 보관을 누르세요. 최신 편집본 하나를 저장하며, 인식 원문과 별도로 유지합니다. 입력만으로는 자동 저장되지 않습니다.'));
  const wavePreview=node('div'),waveLabel=node('label','긴 WAV 미리 듣기 구간'),waveSegment=node('select'),waveListen=button('선택 구간 준비',previewWave),waveContinue=node('input'),waveContinueLabel=node('label');let waveChoiceToken=null,wavePlaying=null;waveContinue.type='checkbox';waveContinueLabel.className='check-row';waveContinueLabel.append(waveContinue,document.createTextNode('구간 이어 듣기'));waveLabel.append(waveSegment);wavePreview.append(waveLabel,waveListen,waveContinueLabel,node('p','한 번에 최대 2분만 준비합니다. 이어 듣기를 켜면 재생을 마친 뒤 다음 구간을 준비해 재생합니다. 구간 전환에 잠시 간격이 생길 수 있습니다. 전사문과 완료 구간은 바꾸지 않습니다.'));wavePreview.hidden=true;speech.append(wavePreview);
  waveSegment.onchange=()=>{wavePlaying=null;preview.pause();};
  preview.addEventListener('ended',()=>{
    if(!waveContinue.checked||!wavePlaying||wavePlaying.token!==wavSource?.token||speechBusy||saving||pending||recorder||!dialog.open)return;
    const next=wavePlaying.index+1;if(next>=waveSegment.options.length){status.textContent='긴 WAV 이어 듣기를 마쳤습니다.';return;}
    waveSegment.value=String(next);previewWave(true);
  });
  function syncWavePreview(){
    wavePreview.hidden=!wavSource;waveContinue.disabled=waveSegment.disabled=waveListen.disabled=!wavSource||speechBusy||saving||pending||!!recorder;
    if(waveChoiceToken!==wavSource?.token){waveChoiceToken=wavSource?.token;waveContinue.checked=false;waveSegment.replaceChildren();if(wavSource)for(const [index,segment]of window.WorkspaceSpeechAudio.segments(wavSource.duration,3600).entries()){const option=node('option',(index+1)+'구간 · '+segment.offset+'~'+Math.ceil(segment.offset+segment.duration)+'초');option.value=String(index);waveSegment.append(option);}}
  }
  async function previewWave(continuePlayback=false){
    if(!wavSource||speechBusy||saving||pending||recorder)return;
    const source=wavSource,index=Number(waveSegment.value),current=++speechVersion,task={version:current};speechTask=task;speechBusy=true;error.textContent='';status.textContent='WAV 미리 듣기 구간 준비 중…';preview.pause();sync();
    try{
      const value=await window.room.request('workspace.speech.wav.segment',{token:source.token,index});
      if(current!==speechVersion||!dialog.open||wavSource!==source)return;
      if(value.fingerprint!==source.fingerprint)throw new Error('WAV 원본 선택을 확인하지 못했습니다. 다시 선택해주세요.');
      let blob;
      if(value.bytes instanceof Uint8Array)blob=window.WorkspaceSpeechAudio.pcmWave(value.bytes);
      else if(value.wave instanceof Uint8Array&&value.wave.byteLength>0&&value.wave.byteLength<=64*1024*1024)blob=new Blob([value.wave],{type:'audio/wav'});
      else throw new Error('미리 들을 WAV 구간을 읽지 못했습니다.');
      clearPreview(false);previewUrl=URL.createObjectURL(blob);preview.src=previewUrl;preview.hidden=false;status.textContent='WAV '+(index+1)+'구간 준비 완료 · 재생 버튼을 누르세요.';
      wavePlaying={token:source.token,index};
      if(continuePlayback===true){await preview.play();if(current!==speechVersion||!dialog.open||wavSource!==source)preview.pause();else status.textContent='WAV '+(index+1)+'구간 이어 듣기 중';}
    }catch(reason){if(current===speechVersion&&dialog.open)error.textContent=reason.message;}
    finally{if(speechTask===task)speechTask=null;if(!speechTask&&!speechConversion){speechBusy=false;sync();}}
  }
  function syncReview(){syncWavePreview();saveReview.disabled=!reviewRecord||reviewSaving||speechBusy||saving||pending||!!recorder;}
  review.addEventListener('input',syncReview);
  async function loadStored(){
    if(speechBusy||saving||pending||recorder)return;const current=++storedVersion,target=conversationId;storedBusy=true;error.textContent='';sync();
    try{
      const items=await window.room.request('workspace.speech.draft.list',{conversationId:target});
      if(current!==storedVersion||!dialog.open||target!==conversationId)return;
      storedRows.replaceChildren();
      for(const item of items){
        const row=node('section'),heading=node('strong',item.name+' · '+item.culture+' · '+item.parts.length+'/'+Math.ceil(item.duration/120)+'구간'),text=node('textarea');
        row.className='routine-row';text.rows=4;text.readOnly=true;text.value=item.parts.join('\n');text.setAttribute('aria-label',item.name+' 인식 원문');
        const bring=edited=>{if(speechBusy||storedBusy||saving||reviewSaving)return;if(review.value&&!confirm('현재 전사문을 이 보관 결과로 바꿀까요? 원본 음성과 완료 구간은 유지합니다.'))return;review.value=edited?item.reviewText:text.value;reviewRecord=item;inserted=false;status.textContent=edited?'보관한 편집본을 불러왔습니다.':'인식 원문을 불러왔습니다.';sync();syncReview();};
        const use=button('원문으로 가져오기',()=>bring(false)),remove=button('보관 결과 지우기',async()=>{
          if(speechBusy||storedBusy||saving||reviewSaving||!confirm('인식 원문과 편집본을 함께 지울까요? 현재 전사문과 원본 파일은 유지합니다.'))return;
          const token=++storedVersion;storedBusy=true;sync();
          try{await window.room.request('workspace.speech.draft.discard',{conversationId:target,fingerprint:item.fingerprint,culture:item.culture,expectedRevision:item.revision});if(token!==storedVersion||!dialog.open)return;if(reviewRecord?.id===item.id){reviewRecord=null;syncReview();}await loadStored();}
          catch(reason){if(token===storedVersion&&dialog.open)error.textContent=reason.message;}
          finally{if(token===storedVersion){storedBusy=false;sync();}}
        });
        row.append(heading,node('p',new Date(item.updatedAt*1000).toLocaleString('ko-KR')),text,use);
        if(typeof item.reviewText==='string'){
          const edited=node('textarea');edited.rows=4;edited.readOnly=true;edited.value=item.reviewText;edited.setAttribute('aria-label',item.name+' 편집본');
          row.append(node('p','최신 편집본 · '+new Date(item.reviewUpdatedAt*1000).toLocaleString('ko-KR')),edited,button('편집본으로 가져오기',()=>bring(true)));
        }
        row.append(remove);storedRows.append(row);
      }
      if(!items.length)storedRows.append(node('p','이 대화에 보관한 전사 결과가 없습니다.'));storedResults.open=true;
    }catch(reason){if(current===storedVersion&&dialog.open)error.textContent=reason.message;}
    finally{if(current===storedVersion){storedBusy=false;sync();}}
  }
  function sync(){syncProgress();start.disabled=pending||saving||!!recorder||speechBusy;device.disabled=pending||saving||switching||!!recorder&&recorder.state!=='recording';stop.disabled=!recorder||recorder.state!=='recording';attach.disabled=saving||pending||!!recorder||!chunks.length||speechBusy||!!sourceFile||!!wavSource;close.disabled=saving;languages.disabled=speechBusy||pending||saving||!!recorder;chooseFile.disabled=chooseWave.disabled=speechBusy||pending||saving||!!recorder;fileInput.disabled=chooseFile.disabled;language.disabled=speechBusy||!language.options.length;transcribe.disabled=speechBusy||pending||saving||!!recorder||!chunks.length&&!sourceFile&&!wavSource||!language.value;speechStop.disabled=!speechBusy;review.disabled=speechBusy;insert.disabled=speechBusy||saving||inserted||!review.value.trim();storedOpen.disabled=speechBusy||pending||saving||!!recorder||storedBusy;for(const button of storedRows.querySelectorAll('button'))button.disabled=speechBusy||saving||storedBusy;}
  function cancelSpeech(){speechVersion++;fileCheck?.();const id=speechJob;speechJob=null;speechBusy=!!speechConversion||!!speechTask;if(id)window.room.request('workspace.speech.cancel',{jobId:id}).catch(()=>{});if(dialog.open)status.textContent=speechBusy?'음성 처리 중단 요청 · 진행 중인 작업의 종료를 기다립니다.':'음성 처리 중단 요청 · 기존 음성과 전사문은 유지합니다.';sync();}
  async function loadAudioFile(file){
    if(speechBusy||pending||saving||recorder)return;if(!file.size||file.size>16*1024*1024){error.textContent='0바이트보다 크고 16MB 이하인 음성 파일을 선택하세요.';return;}
    if(!file.type.startsWith('audio/')&&!/\.(mp3|wav|wave|ogg|oga|opus|m4a|aac|flac|webm|weba)$/i.test(file.name)){error.textContent='지원 가능한 음성 파일을 선택하세요.';return;}
    if((chunks.length||sourceFile||wavSource||review.value)&&!confirm('현재 음성과 전사문을 선택한 파일로 바꿀까요? 파일을 읽지 못하면 기존 내용을 유지합니다.'))return;
    const current=++speechVersion,metadata=node('audio'),url=URL.createObjectURL(file);speechBusy=true;status.textContent='음성 파일 길이 확인 중…';error.textContent='';sync();
    try{
      const duration=await new Promise((resolve,reject)=>{let settled=false;const finish=(reason)=>{if(settled)return;settled=true;clearTimeout(timeout);metadata.onloadedmetadata=null;metadata.onerror=null;fileCheck=null;if(reason)reject(reason);else resolve(metadata.duration);},timeout=setTimeout(()=>finish(new Error('파일 길이 조회 시간이 지났습니다. 다른 음성 파일을 선택하세요.')),15000);fileCheck=()=>finish(new Error('음성 파일 선택을 중단했습니다.'));metadata.preload='metadata';metadata.onloadedmetadata=()=>finish();metadata.onerror=()=>finish(new Error('이 음성 파일의 형식을 읽지 못했습니다. 다른 형식으로 저장한 파일을 선택하세요.'));metadata.src=url;metadata.load();});
      if(current!==speechVersion||!dialog.open)return;window.WorkspaceSpeechAudio.segments(duration);
      releaseWave();clearPreview();sourceFile=file;chunks=[];recorded=null;review.value='';inserted=false;previewUrl=URL.createObjectURL(file);preview.src=previewUrl;preview.hidden=false;status.textContent='전사할 파일 · '+file.name+' · '+Math.ceil(duration)+'초';
      speechProgress=null;
    }catch(reason){if(current===speechVersion&&dialog.open)error.textContent=reason.message;}
    finally{metadata.pause();metadata.removeAttribute('src');metadata.load();URL.revokeObjectURL(url);if(current===speechVersion){speechBusy=false;sync();}}
  }
  async function loadLanguages(){
    if(speechBusy)return;const current=++speechVersion,jobId=crypto.randomUUID();speechJob=jobId;speechBusy=true;error.textContent='';status.textContent='설치된 음성 인식 언어 확인 중…';sync();
    try{const result=await window.room.request('workspace.speech.status',{jobId});if(current!==speechVersion||!dialog.open)return;const previous=language.value;language.replaceChildren();for(const item of result.languages){const option=node('option',item.label+' · '+item.culture);option.value=item.culture;language.append(option);}if([...language.options].some(option=>option.value===previous))language.value=previous;status.textContent=result.languages.length?'언어를 선택한 뒤 녹음을 전사하세요.':'설치된 Windows 음성 인식 언어가 없습니다. 운영체제의 음성 인식 언어 설치 상태를 확인하세요.';}
    catch(reason){if(current===speechVersion&&dialog.open)error.textContent=reason.message;}
    finally{if(current===speechVersion){speechJob=null;speechBusy=false;sync();}}
  }
  async function transcribeRecording(restart=false){
    if(speechBusy||pending||saving||recorder||!chunks.length&&!sourceFile&&!wavSource||!language.value)return;if(review.value&&!confirm('현재 전사문을 새 결과로 바꿀까요?'))return;
    const current=++speechVersion,culture=language.value,nativeInput=wavSource,input=wavSource||sourceFile||chunks,inputName=wavSource?.name||sourceFile?.name||'음성 메모',speechConversation=conversationId,blob=nativeInput?null:sourceFile||new Blob(chunks,{type:'audio/webm'}),task={version:current};speechTask=task;speechBusy=true;error.textContent='';status.textContent='음성 변환 중…';sync();
    try{
      let decoded=null,fingerprint=nativeInput?.fingerprint,duration=nativeInput?.duration;
      if(!nativeInput){const value=await convertAudio(async()=>{const bytes=await blob.arrayBuffer(),fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),value=>value.toString(16).padStart(2,'0')).join(''),decoder=new AudioContext();try{return {decoded:await decoder.decodeAudioData(bytes),fingerprint};}finally{await decoder.close();}});decoded=value.decoded;fingerprint=value.fingerprint;duration=decoded.duration;}if(current!==speechVersion||!dialog.open)return;
      const maximum=nativeInput?3600:600,key={conversationId:speechConversation,fingerprint,culture},segments=window.WorkspaceSpeechAudio.segments(duration,maximum),previous=currentProgress(),fresh=restart===true||!!previous&&previous.parts.length===previous.total;
      let stored=await window.room.request('workspace.speech.draft.get',key);if(current!==speechVersion||!dialog.open)return;
      let progress=window.WorkspaceSpeechAudio.progress(speechProgress,input,culture,duration,fresh,maximum);
      if(!fresh&&stored.parts.length){if(stored.duration!==duration)throw new Error('보관 결과와 디코딩 길이가 다릅니다. 기존 결과는 유지합니다.');const count=Math.min(progress.parts.length,stored.parts.length);if(progress.parts.slice(0,count).some((text,index)=>text!==stored.parts[index]))throw new Error('현재 완료 구간과 보관 결과가 다릅니다. 보관 결과를 확인해주세요.');if(stored.parts.length>progress.parts.length)progress={...progress,parts:[...stored.parts]};}
      speechProgress=progress;syncProgress();
      for(let index=progress.parts.length;index<segments.length;index++){
        const segment=segments[index];
        if(current!==speechVersion||!dialog.open)return;status.textContent='음성 변환 중 · '+(index+1)+' / '+segments.length+'구간';
        let bytes;
        if(nativeInput){
          const value=await window.room.request('workspace.speech.wav.segment',{token:nativeInput.token,index});
          if(current!==speechVersion||!dialog.open)return;
          if(value.fingerprint!==fingerprint)throw new Error('선택한 WAV 원본이 달라졌습니다. 다시 선택해주세요.');
          if(value.bytes instanceof Uint8Array)bytes=value.bytes;
          else{
            if(!(value.wave instanceof Uint8Array)||value.wave.byteLength>64*1024*1024)throw new Error('WAV 구간 응답을 읽지 못했습니다. 원본을 다시 선택해주세요.');
            bytes=await convertAudio(async()=>{
              const packet=value.wave,buffer=packet.byteOffset===0&&packet.byteLength===packet.buffer.byteLength?packet.buffer:packet.buffer.slice(packet.byteOffset,packet.byteOffset+packet.byteLength),decoder=new AudioContext({sampleRate:16000});
              let block;
              try{block=await decoder.decodeAudioData(buffer);}finally{await decoder.close();}
              if(current!==speechVersion||!dialog.open)return null;
              if(block.sampleRate!==16000||block.numberOfChannels<1||block.numberOfChannels>8||Math.abs(block.length-segment.frames)>1)throw new Error('WAV 구간의 변환 길이나 채널을 확인하지 못했습니다. 다른 PCM 형식으로 저장한 원본을 선택하세요.');
              const offline=new OfflineAudioContext(1,segment.frames,16000),source=offline.createBufferSource();
              try{source.buffer=block;source.connect(offline.destination);source.start();const rendered=await offline.startRendering();return window.WorkspaceSpeechAudio.pcm16(rendered.getChannelData(0));}finally{source.disconnect();}
            });
          }
        }else{const rendered=await convertAudio(async()=>{const offline=new OfflineAudioContext(1,segment.frames,16000),source=offline.createBufferSource();try{source.buffer=decoded;source.connect(offline.destination);source.start(0,segment.offset,segment.duration);return await offline.startRendering();}finally{source.disconnect();}});bytes=window.WorkspaceSpeechAudio.pcm16(rendered.getChannelData(0));}if(current!==speechVersion||!dialog.open)return;
        const jobId=crypto.randomUUID();speechJob=jobId;status.textContent='로컬 전사 중 · '+(index+1)+' / '+segments.length+'구간';
        const result=await window.room.request('workspace.speech.transcribe',{jobId,culture,bytes});if(current!==speechVersion||!dialog.open)return;speechJob=null;
        progress=window.WorkspaceSpeechAudio.addPart(progress,index,result.text);speechProgress=progress;syncProgress();
        stored=await window.room.request('workspace.speech.draft.save',{...key,expectedRevision:stored.revision,duration,name:inputName,parts:progress.parts});if(current!==speechVersion||!dialog.open)return;
      }
      const text=progress.parts.join('\n');review.value=text;reviewRecord=stored;inserted=false;status.textContent=text.trim()?'전체 '+segments.length+'구간 전사 완료 · 내용을 확인하고 작성창에 넣으세요.':'인식된 문장이 없습니다. 언어와 녹음 내용을 확인하세요.';
    }catch(reason){if(current===speechVersion&&dialog.open)error.textContent=reason.message;}
    finally{if(speechTask===task)speechTask=null;if(current===speechVersion)speechJob=null;if(!speechTask&&!speechConversion){speechBusy=false;sync();}}
  }
  function insertText(){if(speechBusy||inserted||!review.value.trim())return;const detail={conversationId,text:review.value,accepted:false};window.dispatchEvent(new CustomEvent('workspace:voice-text',{detail}));if(!detail.accepted){error.textContent=detail.error||'녹음을 시작한 대화의 작성창을 준비한 뒤 다시 넣으세요. 기존 전사문은 유지합니다.';return;}inserted=true;error.textContent='';status.textContent='작성창에 넣었습니다. 대화 전송은 별도로 해주세요.';sync();}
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
    if(pending||saving||recorder||speechBusy)return;if((chunks.length||sourceFile||wavSource||review.value)&&!confirm('현재 음성 선택과 전사문을 버리고 다시 녹음할까요? 원본 파일은 유지합니다.'))return;
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder||!window.AudioContext||!MediaRecorder.isTypeSupported('audio/webm;codecs=opus')){error.textContent='이 환경에서 WebM 음성 녹음을 지원하지 않습니다.';return;}
    speechProgress=null;
    const current=++version;releaseWave();clearPreview();sourceFile=null;review.value='';inserted=false;pending=true;discard=false;chunks=[];size=0;recorded=null;error.textContent='';status.textContent='마이크 권한을 기다리는 중…';sync();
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
  async function save(){if(saving||pending||recorder||speechBusy||!chunks.length)return;if(review.value&&!inserted&&!confirm('전사문은 작성창에 넣지 않고 녹음만 첨부할까요? 이 창의 전사문은 닫으면 사라집니다.'))return;if(document.querySelector('#composer').dataset.conversationId!==conversationId){error.textContent='녹음을 시작한 대화로 돌아온 뒤 첨부하세요.';return;}saving=true;sync();error.textContent='';try{recorded||=await window.room.attachments('audio',{bytes:new Uint8Array(await new Blob(chunks,{type:'audio/webm'}).arrayBuffer())});const detail={conversationId,file:recorded,accepted:false};window.dispatchEvent(new CustomEvent('workspace:voice-attach',{detail}));if(!detail.accepted)throw new Error('이 대화에 첨부할 수 없습니다. 첨부 개수와 대화 상태를 확인하세요.');chunks=[];recorded=null;dialog.close();}catch(reason){error.textContent=reason.message;}finally{saving=false;sync();}}
  function cancel(){if(saving)return;if((recorder||chunks.length||sourceFile||wavSource||review.value)&&!confirm('음성 선택과 이 창의 전사문을 버리고 닫을까요? 원본 파일과 작성창에 넣은 내용은 유지합니다.'))return;cancelSpeech();discard=true;version++;pending=false;stopRecording();chunks=[];recorded=null;dialog.close();}
  dialog.addEventListener('cancel',event=>{event.preventDefault();cancel();});dialog.addEventListener('close',()=>{discard=true;version++;pending=false;stopRecording();chunks=[];recorded=null;clearPreview();});window.addEventListener('pagehide',()=>{discard=true;version++;pending=false;stopRecording();clearPreview();});
  dialog.addEventListener('close',()=>{cancelSpeech();sourceFile=null;review.value='';inserted=false;speechProgress=null;syncProgress();});window.addEventListener('pagehide',()=>{cancelSpeech();sourceFile=null;speechProgress=null;syncProgress();});
  dialog.addEventListener('close',releaseWave);window.addEventListener('pagehide',releaseWave);
  dialog.addEventListener('close',()=>{storedVersion++;storedBusy=false;storedRows.replaceChildren();storedResults.open=false;});
  window.addEventListener('beforeunload',event=>{if(pending||recorder||chunks.length||sourceFile||wavSource||saving||speechBusy||review.value&&!inserted){event.preventDefault();event.returnValue='';}});
  navigator.mediaDevices?.addEventListener('devicechange',()=>{if(dialog.open)loadDevices();});preview.addEventListener('error',()=>{if(previewUrl)error.textContent='선택한 음성을 재생하지 못했습니다. 다른 구간이나 지원되는 음성 형식으로 다시 선택하세요. 전사문은 유지합니다.';});
  const open=button('음성 메모',()=>{conversationId=document.querySelector('#composer').dataset.conversationId;if(!conversationId)return;error.textContent='';status.textContent='녹음 준비';dialog.showModal();sync();loadDevices();});document.querySelector('.composer-tools').append(open);sync();
})();
