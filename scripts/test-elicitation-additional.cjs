const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(value,extra={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'map',mode,requestedSchema:{type:'object',properties:{value},required:['value'],...extra}});
test('additional schemas validate only names outside fixed properties and preserve exact types',()=>{
  const schema=form({type:'object',properties:{name:{type:'string'}},required:['name'],additionalProperties:{type:'integer',minimum:1}});
  assert.deepEqual(elicitationContent(schema,{value:{name:'ok',count:2}}),{value:{name:'ok',count:2}});
  for(const value of [{count:2},{name:1},{name:'ok',count:0},{name:'ok',count:'2'},{name:'ok',count:null}])assert.throws(()=>elicitationContent(schema,{value}));
});
test('additional-only objects support local references nested values and explicit null',()=>{
  const source={type:['object','null'],additionalProperties:{$ref:'#/$defs/value'}},definitions={value:{type:['array','null'],items:{type:'boolean'},maxItems:2}};
  const original=structuredClone(source),schema=form(source,{$defs:definitions});
  for(const value of [null,{}, {list:[true,false],empty:null}])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [{list:[1]},{list:[true,false,true]},[]])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(source,original);
});
test('special own names remain data and never change prototypes',()=>{
  const schema=form({type:'object',additionalProperties:{type:'string'}}),value=JSON.parse('{"__proto__":"data","constructor":"value","toString":"own"}');
  const result=elicitationContent(schema,{value});assert.deepEqual(result.value,value);assert.equal(Object.getPrototypeOf(result.value),Object.prototype);assert.equal(Object.hasOwn(result.value,'__proto__'),true);
});
test('required additional names enforce presence while their schema controls null and false',()=>{
  const schema=form({type:'object',properties:{title:{type:'string'}},required:['title','enabled','__proto__'],additionalProperties:{type:['boolean','null']}});
  const value=JSON.parse('{"title":"ok","enabled":false,"__proto__":null}');
  assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const missing of ['title','enabled','__proto__']){const changed={...value};delete changed[missing];assert.throws(()=>elicitationContent(schema,{value:changed}));}
  assert.throws(()=>elicitationContent(schema,{value:{...value,enabled:'false'}}));
  const optional=form({type:'object',required:['extra'],additionalProperties:{type:'string'}});
  assert.deepEqual(elicitationContent(optional,{value:{extra:''}}),{value:{extra:''}});
});
test('impossible required additional schemas and excessive or duplicate names fail closed',()=>{
  const base={type:'object',properties:{known:{type:'string'}},additionalProperties:{type:'string'}};
  for(const required of [['extra','extra'],[1],[''],['x'.repeat(201)],Array.from({length:21},(_,index)=>'extra'+index)])assert.throws(()=>form({...base,required}));
  for(const additionalProperties of [false,undefined])assert.throws(()=>form({...base,required:['extra'],additionalProperties}));
});
test('additional count and key limits do not bypass fixed validation or default rejection',()=>{
  const schema=form({type:'object',additionalProperties:{type:'boolean'}}),value=Object.fromEntries(Array.from({length:20},(_,index)=>['key'+index,false]));
  assert.deepEqual(elicitationContent(schema,{value}),{value});assert.throws(()=>elicitationContent(schema,{value:{...value,overflow:false}}));
  for(const key of ['', 'x'.repeat(201),'control\nkey','\ud800'])assert.throws(()=>elicitationContent(schema,{value:{[key]:true}}));
  assert.throws(()=>elicitationContent(form({type:'object',properties:{}}),{value:{unknown:1}}));
  for(const additionalProperties of [true,null,[],{type:'unknown'}])assert.throws(()=>form({type:'object',properties:{},additionalProperties}));
  assert.throws(()=>form({type:'object',properties:null,additionalProperties:{type:'string'}}));
  assert.throws(()=>form({type:'object',additionalProperties:{type:'string'}},{},'form'));
});
test('root dynamic objects return only the original user keys without an internal wrapper',()=>{
  const requestedSchema={$schema:'https://json-schema.org/draft/2020-12/schema',type:'object',properties:{value:{type:'string'}},required:['value','enabled'],additionalProperties:{type:'boolean'},minProperties:2,maxProperties:3};
  const normalize=mode=>normalizeElicitation({serverName:'fixture',message:'root object',mode,requestedSchema});
  const schema=normalize('openai/form'),content={value:'user data',enabled:false};
  assert.equal(schema.rootObject,true);assert.deepEqual(elicitationContent(schema,content),content);
  for(const invalid of [{},{value:'user data'},{value:'user data',enabled:0},{value:'user data',enabled:false,one:true,two:false},{value:content},null,[]])assert.throws(()=>elicitationContent(schema,invalid));
  assert.throws(()=>normalize('form'));
});
test('root additional-only objects resolve definitions and preserve special own names',()=>{
  const schema=normalizeElicitation({serverName:'fixture',message:'root map',mode:'openai/form',requestedSchema:{type:'object',$defs:{entry:{type:['string','null']}},required:['__proto__'],additionalProperties:{$ref:'#/$defs/entry'}}});
  const content=JSON.parse('{"__proto__":null,"value":"ordinary key","other":"ok"}');
  assert.deepEqual(elicitationContent(schema,content),content);assert.equal(Object.getPrototypeOf(elicitationContent(schema,content)),Object.prototype);
  assert.throws(()=>elicitationContent(schema,{value:'missing own name'}));
});
