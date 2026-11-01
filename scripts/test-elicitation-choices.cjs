const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=source=>normalizeElicitation({serverName:'fixture',message:'choices',mode:'openai/form',requestedSchema:{type:'object',properties:{value:source},required:['value']}});
test('primitive enum choices preserve numbers, booleans, null and empty strings without coercion',()=>{
  const schema=form({type:['string','number','boolean','null'],enum:['',0,false,null],enumNames:['빈 문자열','영','거짓','없음']});
  assert.deepEqual(schema.fields[0].choices.map(choice=>choice.value),['',0,false,null]);
  for(const value of ['',0,false,null])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['0','false','null',true,1,[],{}])assert.throws(()=>elicitationContent(schema,{value}));assert.throws(()=>elicitationContent(schema,{}));
});
test('type, numeric and string constraints intersect enum instead of broadening valid values',()=>{
  const schema=form({type:['string','integer'],enum:['x','ok',0,2,null],minLength:2,minimum:1});
  assert.deepEqual(schema.fields[0].choices.map(choice=>choice.value),['ok',2]);
  for(const value of ['x',0,null])assert.throws(()=>elicitationContent(schema,{value}));
  const nullable=form({type:['string','null'],enum:['ok']});assert.throws(()=>elicitationContent(nullable,{value:null}));
});
test('const requires an explicit value and still validates the underlying type',()=>{
  for(const value of [null,false,0,'']){const schema=form({type:value===null?'null':typeof value,const:value});assert.deepEqual(elicitationContent(schema,{value}),{value});assert.throws(()=>elicitationContent(schema,{}));}
  for(const source of [{type:'string',const:1},{type:'number',enum:[]},{type:'number',enum:[0,-0]},{type:'number',enum:[Infinity]},{type:'object',properties:{},enum:[{}]},{type:'string',enum:['x'],const:'x'},{type:'string',enum:['x'],enumNames:[]}])assert.throws(()=>form(source));
});
test('array enum items retain JSON types and use ordinary array uniqueness rules',()=>{
  const item={type:['integer','boolean','null'],enum:[0,false,null]},schema=form({type:'array',items:item,maxItems:4});
  for(const value of [[0,false,null],[false,false],[]])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [['0'],['false'],['null'],[true],[1]])assert.throws(()=>elicitationContent(schema,{value}));
  const unique=form({type:'array',items:item,uniqueItems:true});assert.throws(()=>elicitationContent(unique,{value:[false,false]}));
});
test('item enum constraints are retained instead of being discarded as selection metadata',()=>{
  const schema=form({type:'array',items:{type:'string',enum:['x','okay'],minLength:2},maxItems:2});
  assert.deepEqual(elicitationContent(schema,{value:['okay','okay']}),{value:['okay','okay']});assert.throws(()=>elicitationContent(schema,{value:['x']}));
});
