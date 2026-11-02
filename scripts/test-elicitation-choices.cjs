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
  for(const source of [{type:'string',const:1},{type:'number',enum:[]},{type:'number',enum:[0,-0]},{type:'number',enum:[Infinity]},{type:'string',enum:['x'],const:'other'},{type:'string',enum:['x'],enumNames:[]}])assert.throws(()=>form(source));
});

test('structured enum equality ignores object key order and preserves ordered arrays and exact types',()=>{
  const item={type:'object',properties:{name:{type:'string'},values:{type:'array',items:{type:['integer','boolean','null']}}},required:['name','values'],additionalProperties:false};
  const value={name:'kept',values:[0,false,null]},source={...item,enum:[value],enumNames:['선택할 객체']},schema=form(source);
  assert.deepEqual(schema.fields[0].choices.map(choice=>choice.label),['선택할 객체']);
  const result=elicitationContent(schema,{value:{values:[0,false,null],name:'kept'}});
  assert.deepEqual(result,{value});assert.notEqual(result.value,value);assert.notEqual(result.value.values,value.values);
  for(const value of [{name:'kept',values:[false,0,null]},{name:'kept',values:[0,false]},{name:'changed',values:[0,false,null]},{name:'kept',values:['0',false,null]}])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(source.enum,[value]);
  const array=form({type:'array',items:{type:'integer'},enum:[[1,2],[2,1]]});
  for(const value of [[1,2],[2,1]])assert.deepEqual(elicitationContent(array,{value}),{value});
  assert.throws(()=>elicitationContent(array,{value:[1,1]}));
});

test('enum and const intersect without losing enum labels or weakening base constraints',()=>{
  const schema=form({type:'integer',minimum:2,enum:[1,2,3],enumNames:['일','이','삼'],const:2});
  assert.deepEqual(schema.fields[0].choices,[{value:2,label:'이'}]);
  assert.deepEqual(elicitationContent(schema,{value:2}),{value:2});
  for(const value of [1,3,'2'])assert.throws(()=>elicitationContent(schema,{value}));
  for(const source of [{type:'integer',minimum:2,enum:[1,2],const:1},{type:'boolean',enum:[false],const:0}])assert.throws(()=>form(source));
  const object={type:'object',properties:{a:{type:'integer'},b:{type:'boolean'}},required:['a','b'],additionalProperties:false};
  const structured=form({...object,enum:[{a:0,b:false}],const:{b:false,a:0}});
  assert.deepEqual(elicitationContent(structured,{value:{a:0,b:false}}),{value:{a:0,b:false}});
  const constant=form({type:'array',items:{type:'integer'},const:[1,2]});
  assert.deepEqual(elicitationContent(constant,{value:[1,2]}),{value:[1,2]});
  assert.throws(()=>elicitationContent(constant,{value:[2,1]}));
});

test('structured enum values reject semantic duplicates and share bounded JSON validation',()=>{
  assert.throws(()=>form({type:'object',properties:{a:{type:'integer'},b:{type:'integer'}},enum:[{a:1,b:2},{b:2,a:1}]}));
  let deep=null;for(let index=0;index<7;index++)deep=[deep];
  for(const value of [deep,Array(1001).fill(null),{large:'x'.repeat(10001)},9007199254740992])assert.throws(()=>form({type:['object','array','number'],properties:{},additionalProperties:true,items:true,enum:[value]}));
  const source={type:'object',properties:{},additionalProperties:true,enum:[JSON.parse('{"__proto__":{"data":true}}')]};
  const schema=form(source),content={value:JSON.parse('{"__proto__":{"data":true}}')};
  const result=elicitationContent(schema,content);assert.deepEqual(result,content);assert.equal(Object.getPrototypeOf(result.value),Object.prototype);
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
