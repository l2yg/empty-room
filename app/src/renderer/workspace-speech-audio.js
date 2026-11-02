(() => {
  function segments(duration,maximum=600){
    if(![600,3600].includes(maximum)||typeof duration!=='number'||!Number.isFinite(duration)||duration<=0||duration>maximum)throw new Error('지원하는 길이 안에서 음성 파일을 선택하세요.');
    return Array.from({length:Math.ceil(duration/120)},(_,index)=>{const offset=index*120,length=Math.min(120,duration-offset);return {offset,duration:length,frames:Math.min(1920000,Math.ceil(length*16000))};});
  }
  function pcm16(samples){
    if(!(samples instanceof Float32Array)||!samples.length||samples.length>1920000)throw new Error('변환한 음성 구간의 길이를 확인하세요.');
    const bytes=new Uint8Array(samples.length*2),view=new DataView(bytes.buffer);
    for(let index=0;index<samples.length;index++){if(!Number.isFinite(samples[index]))throw new Error('음성 샘플을 읽지 못했습니다.');const value=Math.max(-1,Math.min(1,samples[index]));view.setInt16(index*2,Math.round(value*(value<0?32768:32767)),true);}return bytes;
  }
  function progress(previous,input,culture,duration,restart=false,maximum=600){
    const total=segments(duration,maximum).length;
    if(typeof culture!=='string'||!/^[A-Za-z0-9-]{2,40}$/.test(culture))throw new Error('전사 언어를 확인하세요.');
    if(restart!==true&&previous?.input===input&&previous.culture===culture&&previous.duration===duration&&previous.total===total&&Array.isArray(previous.parts)&&previous.parts.length<=total&&previous.parts.every(part=>typeof part==='string')&&previous.parts.join('\n').length<=20000)return previous;
    return {input,culture,duration,total,parts:[]};
  }
  function addPart(state,index,text){
    if(!state||!Array.isArray(state.parts)||index!==state.parts.length||index>=state.total||typeof text!=='string')throw new Error('전사 구간의 순서와 결과를 확인하세요.');
    const parts=[...state.parts,text];if(parts.join('\n').length>20000)throw new Error('전체 전사문이 20,000자를 넘었습니다. 완료한 구간과 이전 전사문은 유지합니다.');return {...state,parts};
  }
  const api={segments,pcm16,progress,addPart};if(typeof module!=='undefined'&&module.exports)module.exports=api;else window.WorkspaceSpeechAudio=api;
})();
