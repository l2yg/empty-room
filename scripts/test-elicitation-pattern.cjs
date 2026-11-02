const test=require('node:test');
const assert=require('node:assert/strict');
const {Script}=require('node:vm');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const {checkPattern}=require('../app/src/main/workspace-elicitation-pattern.cjs');

const form=(source,mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'pattern conditions',mode,requestedSchema:{type:'object',properties:{value:source},required:['value']}});

test('pattern uses Unicode partial matching and preserves submitted strings',()=>{
  const partial=form({type:'string',pattern:'cat'});assert.deepEqual(elicitationContent(partial,{value:'a cat nearby'}),{value:'a cat nearby'});assert.throws(()=>elicitationContent(partial,{value:'dog'}));
  const anchored=form({type:'string',pattern:'^cat$'});assert.throws(()=>elicitationContent(anchored,{value:'a cat nearby'}));
  const unicode=form({type:'string',pattern:'^.$'});assert.deepEqual(elicitationContent(unicode,{value:'😀'}),{value:'😀'});assert.throws(()=>elicitationContent(unicode,{value:'ab'}));
  assert.deepEqual(elicitationContent(form({type:'string',pattern:''}),{value:'unchanged'}),{value:'unchanged'});
  for(const pattern of ['(', '[z-a]', '\\', true, null, 'x'.repeat(10001)])assert.throws(()=>form({type:'string',pattern}));
  assert.throws(()=>form({type:'string',pattern:'x'},'form'));
});

test('pattern intersects enums, nullable and typed union constraints',()=>{
  const selected=form({type:'string',pattern:'^a',enum:['alpha','beta']});assert.deepEqual(selected.fields[0].choices.map(choice=>choice.value),['alpha']);
  assert.deepEqual(elicitationContent(form({type:['string','null'],pattern:'^a'}),{value:null}),{value:null});
  const union=form({type:['string','integer'],pattern:'^a'});assert.deepEqual(elicitationContent(union,{value:2}),{value:2});assert.throws(()=>elicitationContent(union,{value:'beta'}));
  const conjunction=form({allOf:[{type:'string',minLength:2},{pattern:'^a'}]});assert.deepEqual(elicitationContent(conjunction,{value:'alpha'}),{value:'alpha'});assert.throws(()=>elicitationContent(conjunction,{value:'beta'}));
});

test('pattern participates in conditions, exclusions, arrays and property names',()=>{
  const condition=form({type:'string',if:{pattern:'^a'},then:{minLength:3},else:{maxLength:2}});
  assert.deepEqual(elicitationContent(condition,{value:'abc'}),{value:'abc'});assert.throws(()=>elicitationContent(condition,{value:'ab'}));assert.throws(()=>elicitationContent(condition,{value:'bbb'}));
  const excluded=form({type:'string',not:{pattern:'secret'}});assert.throws(()=>elicitationContent(excluded,{value:'a secret'}));
  const array=form({type:'array',items:{type:'string',pattern:'^[A-Z]+$'},maxItems:2});assert.deepEqual(elicitationContent(array,{value:['OK']}),{value:['OK']});assert.throws(()=>elicitationContent(array,{value:['bad']}));
  const names=form({type:'object',additionalProperties:{type:'integer'},propertyNames:{pattern:'^key-'}});assert.deepEqual(elicitationContent(names,{value:{'key-one':1}}),{value:{'key-one':1}});assert.throws(()=>elicitationContent(names,{value:{other:1}}));
});

test('pattern execution failures are fatal across anyOf, not and conditional fallback',()=>{
  const forms=[form({anyOf:[{type:'string',pattern:'x'},{type:'string'}]}),form({type:'string',not:{pattern:'x'}}),form({type:'string',if:{pattern:'x'},then:{minLength:1},else:{minLength:0}})];
  const original=Script.prototype.runInNewContext;
  Script.prototype.runInNewContext=function(context,options){assert.equal(options.contextCodeGeneration.strings,false);assert.equal(options.contextCodeGeneration.wasm,false);assert.ok(options.timeout>0&&options.timeout<=50);throw new Error('fixture timeout');};
  try{for(const schema of forms)assert.throws(()=>elicitationContent(schema,{value:'data'}),/정규식/);}finally{Script.prototype.runInNewContext=original;}
});

test('an exhausted shared pattern budget never starts another evaluation',()=>{
  const budget={remaining:100,patternWork:{used:250}},original=Script.prototype.runInNewContext;let called=false;
  Script.prototype.runInNewContext=function(){called=true;return true;};
  try{assert.throws(()=>checkPattern('x','x',budget),/전체 처리 시간/);assert.equal(called,false);assert.equal(budget.remaining,-1);}finally{Script.prototype.runInNewContext=original;}
});

test('pathological backtracking terminates with an error under an outer process deadline',()=>{
  const target=path.join(__dirname,'../app/src/main/workspace-elicitation-pattern.cjs');
  const program='const {checkPattern}=require(process.argv[1]);try{checkPattern("(a+)+$","a".repeat(1000)+"!",{remaining:100});process.exitCode=2;}catch(error){if(!/정규식/.test(error.message))process.exitCode=3;}';
  execFileSync(process.execPath,['-e',program,target],{timeout:3000,windowsHide:true,stdio:'pipe'});
});
