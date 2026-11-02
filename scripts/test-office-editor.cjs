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
  const page={revision,offset:0,nextOffset:null,totalFields:1,fields:[{index:0,text:'원문',editable:true,styleEditable:true,style:{bold:null,italic:null},runFirstIndex:0,runTextCount:1,paragraphStyleEditable:true,paragraphStyle:{alignment:null},paragraphFirstIndex:0,paragraphTextCount:1}]};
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
  return {editor,calls,page,button,snapshot:()=>JSON.parse(JSON.stringify(options.snapshot())),setStored:edits=>{stored={baseRevision:revision,draftRevision:1,offset:0,unsaved:true,edits};},failReview:()=>{reviewError=new Error('다른 페이지의 서식 충돌');},changeDuringReview:()=>{changedDuringReview=true;}};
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
  const f=await fixture(),alignment=f.editor.element.querySelectorAll('select')[6],text=f.editor.element.querySelectorAll('textarea')[0];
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
