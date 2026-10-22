window.RoomGlassShowcase = () => {
  const U = window.RoomUI;
  const root = U.node('div','glass-gallery');
  const intro = U.node('header','glass-intro');
  intro.append(U.node('span','eyebrow','FROSTED / TRANSLUCENT / SOFT'),U.node('h2','','빛을 담은 작업실'),U.node('p','muted','기본 페이지와 같은 컴포넌트를 유리 배리언트로 살펴보세요.'));
  const controls = U.node('div','glass-controls');
  const stage = U.node('div','glass-stage glass-page');
  const settings = {color:'#ffffff',opacity:.18,blur:16};
  const floating = new Set();
  const props = () => ({variant:'glass',glass:{...settings}});
  function update() {
    stage.style.setProperty('--glass-color',settings.color);
    stage.style.setProperty('--glass-opacity',settings.opacity);
    stage.style.setProperty('--glass-blur',settings.blur+'px');
    opacityLabel.textContent='불투명도 · '+Math.round(settings.opacity*100)+'%';
    blurLabel.textContent='흐림 · '+settings.blur+'px';
    for (const element of stage.querySelectorAll('.ui-glass')) U.appearance(element,props());
    for (const element of floating) {
      if (!element.isConnected) floating.delete(element);
      else { U.appearance(element,props()); for (const child of element.querySelectorAll('.ui-glass')) U.appearance(child,props()); }
    }
  }
  const color = U.input({type:'color',value:settings.color,onChange:value=>{settings.color=value;update();}});
  const opacity = U.input({type:'range',value:18,min:0,max:100,step:1,onChange:value=>{settings.opacity=Number(value)/100;update();}});
  const blur = U.input({type:'range',value:16,min:0,max:40,step:1,onChange:value=>{settings.blur=Number(value);update();}});
  const opacityField = U.field({label:'불투명도 · 18%',control:opacity}), opacityLabel = opacityField.querySelector('label');
  const blurField = U.field({label:'흐림 · 16px',control:blur}), blurLabel = blurField.querySelector('label');
  controls.append(U.field({label:'유리 색상',control:color}),opacityField,blurField,U.button({text:'기본값으로',variant:'outline',icon:'refresh',onClick:()=>{
    Object.assign(settings,{color:'#ffffff',opacity:.18,blur:16});color.value=settings.color;opacity.value=18;blur.value=16;update();
  }}));
  root.append(intro,controls,stage,U.node('p','glass-note','유리 색상·불투명도·흐림을 조절할 수 있습니다. 예제는 실제 모델을 호출하지 않습니다.'));
  window.RoomComponentExamples(stage,{variant:'glass',getGlass:()=>({...settings}),onFloating:element=>floating.add(element)});
  update();
  return root;
};
