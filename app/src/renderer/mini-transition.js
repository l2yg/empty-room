window.miniTransition.ready(async({image,source,target})=>{
  const snapshot=document.getElementById('snapshot');
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){window.miniTransition.done();return;}
  snapshot.src=image;
  snapshot.style.left=source.x+'px';snapshot.style.top=source.y+'px';
  snapshot.style.width=source.width+'px';snapshot.style.height=source.height+'px';
  try {
    await snapshot.decode();
    const scale=Math.min(target.width/source.width,target.height/source.height);
    const x=target.x+(target.width-source.width*scale)/2-source.x;
    const y=target.y+(target.height-source.height*scale)/2-source.y;
    const animation=snapshot.animate([
      {transform:'translate(0,0) scale(1)',opacity:1},
      {transform:`translate(${x}px,${y}px) scale(${scale})`,opacity:0}
    ],{duration:480,easing:'cubic-bezier(.3,0,.18,1)',fill:'forwards'});
    await animation.finished;
  } finally {window.miniTransition.done();}
});
