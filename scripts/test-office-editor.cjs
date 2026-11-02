const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

class Element{
  constructor(tag,text){this.tag=tag;this.children=[];this.textContent=text??'';this.dataset={};this.isConnected=true;this.value='';}
  append(...children){this.children.push(...children);}
  prepend(...children){this.children.unshift(...children);}
  replaceChildren(...children){this.children=[...children];}
  setAttribute(){}
  querySelectorAll(selector){const tags=selector.split(',');return this.children.flatMap(child=>child instanceof Element?[...(tags.includes(child.tag)?[child]:[]),...child.querySelectorAll(selector)]:[]);}
}

async function fixture(){
  const revision='a'.repeat(64),calls=[],microtasks=[];
  const page={revision,offset:0,nextOffset:null,totalFields:1,fields:[{index:0,text:'원문',editable:true,styleEditable:true,style:{bold:null,italic:null},runFirstIndex:0,runTextCount:1,paragraphStyleEditable:true,paragraphStyle:{alignment:null},paragraphFirstIndex:0,paragraphTextCount:1,paragraphSpacingEditable:true,lineSpacingEditable:true,paragraphSpacing:{spaceBefore:null,spaceAfter:6,lineSpacing:null,attributes:{after:'120'}},paragraphIndentationEditable:true,paragraphIndentation:{indentLeft:null,indentRight:null,indentStart:null,indentEnd:null,indentFirstLine:null,indentHanging:null,attributes:{}}}]};
  let stored=null,reviewError=null,changedDuringReview=false,options;
  const context={document:{createElement:tag=>new Element(tag)},confirm:()=>true,crypto:{randomUUID:()=> '1'.repeat(32)},queueMicrotask:fn=>microtasks.push(fn),window:{room:{request:async(method,params)=>{
    calls.push({method,params:structuredClone(params)});
    if(method.endsWith('.draft.get'))return {draft:structuredClone(stored)};
    if(method.endsWith('.review')){if(reviewError)throw reviewError;if(changedDuringReview)stored={...stored,draftRevision:stored.draftRevision+1};return {revision,edits:params.edits};}
    if(method.endsWith('.read'))return structuredClone(page);
    throw new Error('Unexpected request: '+method);
  }},WorkspaceOfficeAutosave:class{
    constructor(value){options=value;this.busy=false;this.failed=false;}
    reset(){}kick(){}request(){}close(){return true;}async drain(){return true;}
  }}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app/src/renderer/workspace-office-editor.js'),'utf8'),context);
  const editor=context.window.WorkspaceOfficeEditor({id:'attachment'});await microtasks.shift()();
  const button=text=>editor.element.querySelectorAll('button').find(element=>element.textContent===text);
  return {editor,calls,page,button,select:(title,index=0)=>editor.element.querySelectorAll('label').find(element=>element.textContent===title).querySelectorAll('select')[index],snapshot:()=>JSON.parse(JSON.stringify(options.snapshot())),setStored:edits=>{stored={baseRevision:revision,draftRevision:1,offset:0,unsaved:true,edits};},failReview:()=>{reviewError=new Error('다른 페이지의 서식 충돌');},changeDuringReview:()=>{changedDuringReview=true;}};
}

test('style-only changes survive typing and returning text to the original',async()=>{
  const f=await fixture(),input=f.editor.element.querySelectorAll('textarea')[0],bold=f.editor.element.querySelectorAll('select')[0];
  bold.value='false';bold.onchange();assert.deepEqual(f.snapshot().edits,[{index:0,original:'원문',text:'원문',bold:false}]);
  input.value='수정';input.oninput();assert.equal(f.snapshot().edits[0].bold,false);
  input.value='원문';input.oninput();assert.equal(f.snapshot().edits[0].bold,false);assert.equal(f.editor.dirty(),true);
  bold.value='original';bold.onchange();assert.equal(f.snapshot(),null);assert.equal(f.editor.dirty(),false);
});

test('manual restore reviews offscreen edits before replacing current input',async()=>{
  const f=await fixture(),input=f.editor.element.querySelectorAll('textarea')[0];input.value='현재 입력';input.oninput();
  const incoming=[{index:60,original:'다른 페이지',text:'수정',bold:true}];f.setStored(incoming);f.failReview();
  await f.button('보관 초안 불러오기').onclick();
  assert.deepEqual(f.calls.find(call=>call.method.endsWith('.review')).params.edits,incoming);
  assert.equal(f.editor.element.querySelectorAll('textarea')[0].value,'현재 입력');
  assert.equal(f.editor.dirty(),true);
});

test('font size changes persist through text input and distinguish inheritance from original',async()=>{
  const f=await fixture(),mode=f.editor.element.querySelectorAll('select')[2],size=f.editor.element.querySelectorAll('input').find(element=>element.type==='number'),text=f.editor.element.querySelectorAll('textarea')[0];
  assert.equal(size.disabled,true);mode.value='custom';mode.onchange();assert.equal(size.disabled,false);
  size.value='12.5';size.onchange();assert.equal(f.snapshot().edits[0].fontSize,12.5);
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].fontSize,12.5);
  size.value='12.25';size.onchange();assert.equal(size.value,'12.5');assert.equal(f.snapshot().edits[0].fontSize,12.5);
  mode.value='inherit';mode.onchange();assert.equal(f.snapshot().edits[0].fontSize,null);assert.equal(size.disabled,true);
  mode.value='original';mode.onchange();assert.equal(Object.hasOwn(f.snapshot().edits[0],'fontSize'),false);
});

test('underline-only edits keep explicit none distinct from inheritance and original',async()=>{
  const f=await fixture(),underline=f.editor.element.querySelectorAll('select')[3],text=f.editor.element.querySelectorAll('textarea')[0];
  underline.value='none';underline.onchange();assert.equal(f.snapshot().edits[0].underline,'none');assert.equal(f.editor.dirty(),true);
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].underline,'none');
  text.value='원문';text.oninput();underline.value='inherit';underline.onchange();assert.equal(f.snapshot().edits[0].underline,null);
  underline.value='original';underline.onchange();assert.equal(f.snapshot(),null);assert.equal(f.editor.dirty(),false);
});

test('color controls retain text edits and distinguish explicit auto, inheritance and original',async()=>{
  const f=await fixture(),mode=f.editor.element.querySelectorAll('select')[4],color=f.editor.element.querySelectorAll('input').find(element=>element.type==='color'),text=f.editor.element.querySelectorAll('textarea')[0];
  assert.equal(color.disabled,true);mode.value='custom';mode.onchange();assert.equal(color.disabled,false);
  color.value='#aabbcc';color.oninput();assert.equal(f.snapshot().edits[0].color,'AABBCC');
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].color,'AABBCC');
  mode.value='auto';mode.onchange();assert.equal(f.snapshot().edits[0].color,'auto');assert.equal(color.disabled,true);
  mode.value='inherit';mode.onchange();assert.equal(f.snapshot().edits[0].color,null);
  mode.value='original';mode.onchange();assert.equal(Object.hasOwn(f.snapshot().edits[0],'color'),false);assert.equal(f.snapshot().edits[0].text,'수정');
});

test('font controls preserve names while typing text and distinguish inheritance from original',async()=>{
  const f=await fixture(),mode=f.editor.element.querySelectorAll('select')[5],font=f.editor.element.querySelectorAll('input').find(element=>element.type==='text'),text=f.editor.element.querySelectorAll('textarea')[0];
  assert.equal(font.disabled,true);mode.value='custom';mode.onchange();assert.equal(font.disabled,false);
  font.value='한글 글꼴 & Name';font.onchange();assert.equal(f.snapshot().edits[0].fontFamily,'한글 글꼴 & Name');
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].fontFamily,'한글 글꼴 & Name');
  font.value=' bad';font.onchange();assert.equal(font.value,'한글 글꼴 & Name');assert.equal(f.snapshot().edits[0].fontFamily,'한글 글꼴 & Name');
  mode.value='inherit';mode.onchange();assert.equal(f.snapshot().edits[0].fontFamily,null);assert.equal(font.disabled,true);
  mode.value='original';mode.onchange();assert.equal(Object.hasOwn(f.snapshot().edits[0],'fontFamily'),false);assert.equal(f.snapshot().edits[0].text,'수정');
});

test('paragraph alignment persists through typing and distinguishes inheritance from original',async()=>{
  const f=await fixture(),alignment=f.select('문단 정렬'),text=f.editor.element.querySelectorAll('textarea')[0];
  alignment.value='center';alignment.onchange();assert.equal(f.snapshot().edits[0].alignment,'center');
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].alignment,'center');
  text.value='원문';text.oninput();alignment.value='inherit';alignment.onchange();assert.equal(f.snapshot().edits[0].alignment,null);
  alignment.value='original';alignment.onchange();assert.equal(f.snapshot(),null);assert.equal(f.editor.dirty(),false);
});

test('manual restore keeps current input when the stored draft changes during review',async()=>{
  const f=await fixture(),input=f.editor.element.querySelectorAll('textarea')[0];input.value='현재 입력';input.oninput();
  f.setStored([{index:0,original:'원문',text:'보관 내용',italic:null}]);f.changeDuringReview();
  await f.button('보관 초안 불러오기').onclick();
  assert.equal(f.editor.element.querySelectorAll('textarea')[0].value,'현재 입력');
  assert.equal(f.calls.filter(call=>call.method.endsWith('.draft.get')).length,3);
});

test('empty drafts restore without sending an invalid empty review request',async()=>{
  const f=await fixture(),input=f.editor.element.querySelectorAll('textarea')[0];input.value='현재 입력';input.oninput();f.setStored([]);
  await f.button('보관 초안 불러오기').onclick();
  assert.equal(f.calls.some(call=>call.method.endsWith('.review')),false);
  assert.equal(f.editor.element.querySelectorAll('textarea')[0].value,'원문');assert.equal(f.editor.dirty(),false);
});

test('paragraph spacing distinguishes zero inheritance and original while preserving text edits',async()=>{
  const f=await fixture(),mode=f.select('문단 앞 간격'),amount=f.editor.element.querySelectorAll('input').filter(element=>element.type==='number')[1],text=f.editor.element.querySelectorAll('textarea')[0];
  assert.equal(amount.disabled,true);mode.value='custom';mode.onchange();assert.equal(amount.disabled,false);assert.equal(f.snapshot().edits[0].spaceBefore,0);
  amount.value='12.35';amount.onchange();assert.equal(f.snapshot().edits[0].spaceBefore,12.35);
  amount.value='0.01';amount.onchange();assert.equal(amount.value,'12.35');assert.equal(f.snapshot().edits[0].spaceBefore,12.35);
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].spaceBefore,12.35);
  mode.value='inherit';mode.onchange();assert.equal(f.snapshot().edits[0].spaceBefore,null);assert.equal(amount.disabled,true);
  mode.value='original';mode.onchange();assert.equal(Object.hasOwn(f.snapshot().edits[0],'spaceBefore'),false);assert.equal(f.snapshot().edits[0].text,'수정');
});

test('line spacing converts displayed units and preserves inheritance and text edits',async()=>{
  const f=await fixture(),mode=f.select('줄간격'),rule=f.select('줄간격',1),amount=f.editor.element.querySelectorAll('input').filter(element=>element.type==='number')[3],text=f.editor.element.querySelectorAll('textarea')[0];
  mode.value='custom';mode.onchange();assert.equal(amount.disabled,false);assert.deepEqual(f.snapshot().edits[0].lineSpacing,{rule:'auto',value:240});
  amount.value='1.15';amount.onchange();assert.deepEqual(f.snapshot().edits[0].lineSpacing,{rule:'auto',value:276});
  amount.value='1.001';amount.onchange();assert.equal(f.snapshot(),null);assert.equal(amount.value,'1.001');assert.equal(f.editor.dirty(),true);
  rule.value='exact';rule.onchange();assert.equal(amount.value,'12');assert.deepEqual(f.snapshot().edits[0].lineSpacing,{rule:'exact',value:240});
  amount.value='12.25';amount.onchange();assert.deepEqual(f.snapshot().edits[0].lineSpacing,{rule:'exact',value:245});
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].lineSpacing.value,245);
  mode.value='inherit';mode.onchange();assert.equal(f.snapshot().edits[0].lineSpacing,null);assert.equal(amount.disabled,true);assert.equal(rule.disabled,true);
  mode.value='original';mode.onchange();assert.equal(Object.hasOwn(f.snapshot().edits[0],'lineSpacing'),false);assert.equal(f.snapshot().edits[0].text,'수정');
});

test('invalid line spacing blocks save draft restore and paging until corrected or explicitly discarded',async()=>{
  const f=await fixture(),mode=f.select('줄간격'),amount=f.editor.element.querySelectorAll('input').filter(element=>element.type==='number')[3];
  mode.value='custom';mode.onchange();amount.value='1.001';amount.oninput();const before=f.calls.length;
  for(const title of ['DOCX 편집 사본 저장','초안 보관','보관 초안 불러오기','다음 50구간']){
    assert.equal(f.button(title).disabled,true);await f.button(title).onclick();
  }
  assert.equal(f.calls.length,before);assert.equal(f.snapshot(),null);assert.equal(amount.value,'1.001');
  amount.value='1.5';amount.oninput();assert.deepEqual(f.snapshot().edits[0].lineSpacing,{rule:'auto',value:360});assert.equal(f.button('DOCX 편집 사본 저장').disabled,false);
  amount.value='';amount.oninput();assert.equal(f.snapshot(),null);mode.value='original';mode.onchange();assert.equal(f.editor.dirty(),false);
});

test('indentation controls retain signed points explicit zero inheritance and text',async()=>{
  const f=await fixture(),mode=f.select('왼쪽 들여쓰기'),amount=f.editor.element.querySelectorAll('input').filter(element=>element.type==='number')[4],text=f.editor.element.querySelectorAll('textarea')[0];
  mode.value='custom';mode.onchange();assert.equal(f.snapshot().edits[0].indentLeft,0);
  amount.value='-12.35';amount.onchange();assert.equal(f.snapshot().edits[0].indentLeft,-12.35);
  amount.value='0.01';amount.onchange();assert.equal(amount.value,'-12.35');assert.equal(f.snapshot().edits[0].indentLeft,-12.35);
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].indentLeft,-12.35);
  mode.value='inherit';mode.onchange();assert.equal(f.snapshot().edits[0].indentLeft,null);assert.equal(amount.disabled,true);
  mode.value='original';mode.onchange();assert.equal(Object.hasOwn(f.snapshot().edits[0],'indentLeft'),false);assert.equal(f.snapshot().edits[0].text,'수정');
});

test('highlight keeps explicit none distinct from inheritance original and text edits',async()=>{
  const f=await fixture(),highlight=f.editor.element.querySelectorAll('select')[6],text=f.editor.element.querySelectorAll('textarea')[0];
  highlight.value='none';highlight.onchange();assert.equal(f.snapshot().edits[0].highlight,'none');assert.equal(f.editor.dirty(),true);
  text.value='수정';text.oninput();assert.equal(f.snapshot().edits[0].highlight,'none');highlight.value='yellow';highlight.onchange();assert.equal(f.snapshot().edits[0].highlight,'yellow');
  highlight.value='inherit';highlight.onchange();assert.equal(f.snapshot().edits[0].highlight,null);highlight.value='original';highlight.onchange();assert.equal(Object.hasOwn(f.snapshot().edits[0],'highlight'),false);assert.equal(f.snapshot().edits[0].text,'수정');
});

test('strike controls switch mutually exclusive direct settings and restore both original flags',async()=>{
  const f=await fixture(),single=f.select('단일 취소선'),double=f.select('이중 취소선');
  single.value='true';single.onchange();assert.equal(f.snapshot().edits[0].strike,true);assert.equal(f.snapshot().edits[0].doubleStrike,null);assert.equal(double.value,'inherit');
  double.value='false';double.onchange();assert.equal(f.snapshot().edits[0].doubleStrike,false);assert.equal(f.snapshot().edits[0].strike,null);assert.equal(single.value,'inherit');
  double.value='original';double.onchange();assert.equal(f.snapshot(),null);assert.equal(single.value,'original');assert.equal(f.editor.dirty(),false);
});

test('baseline is distinct from inherited position and survives text edits',async()=>{
  const f=await fixture(),position=f.select('첨자 위치'),text=f.editor.element.querySelectorAll('textarea')[0];
  position.value='baseline';position.onchange();assert.equal(f.snapshot().edits[0].verticalAlignment,'baseline');text.value='수정';text.oninput();
  position.value='superscript';position.onchange();assert.equal(f.snapshot().edits[0].verticalAlignment,'superscript');position.value='inherit';position.onchange();assert.equal(f.snapshot().edits[0].verticalAlignment,null);
  position.value='original';position.onchange();assert.equal(Object.hasOwn(f.snapshot().edits[0],'verticalAlignment'),false);assert.equal(f.snapshot().edits[0].text,'수정');
});
