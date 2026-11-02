(function(root){
  function gainAt(frame,frames,gain,fadeInFrames,fadeOutFrames){
    let value=gain;
    if(fadeInFrames&&frame<fadeInFrames)value*=fadeInFrames===1?0:Math.max(0,frame)/(fadeInFrames-1);
    if(fadeOutFrames&&frame>=frames-fadeOutFrames)value*=fadeOutFrames===1?0:Math.max(0,frames-1-frame)/(fadeOutFrames-1);
    return Math.max(0,Math.min(1,value));
  }
  if(typeof module==='object'&&module.exports)module.exports={gainAt};
  else root.WorkspaceAudioEnvelope={gainAt};
})(globalThis);
