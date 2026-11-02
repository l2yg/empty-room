const test=require('node:test');
const assert=require('node:assert/strict');
const {Script}=require('node:vm');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');

const form=source=>normalizeElicitation({serverName:'fixture',message:'patterned keys',mode:'openai/form',requestedSchema:{type:'object',properties:{value:source},required:['value']}});

test('all matching key patterns intersect independently of additional properties',()=>{
  const schema=form({type:'object',patternProperties:{'^a':{type:'integer',minimum:0},'z$':{type:'integer',maximum:5}},additionalProperties:false});
  assert.ok(schema.fields[0].dynamicInput);assert.equal(schema.fields[0].additional,undefined);
  assert.deepEqual(elicitationContent(schema,{value:{az:3}}),{value:{az:3}});
  for(const value of [{az:-1},{az:6},{other:3},{az:'3'}])assert.throws(()=>elicitationContent(schema,{value}));
  const additional=form({type:'object',patternProperties:{'^n':{type:'integer'}},additionalProperties:{type:'string'}});
  assert.deepEqual(elicitationContent(additional,{value:{number:2,other:'text'}}),{value:{number:2,other:'text'}});assert.throws(()=>elicitationContent(additional,{value:{other:2}}));
});

test('fixed properties also satisfy patterns and patterned required names remain available',()=>{
  const schema=form({type:'object',properties:{name:{type:'string',minLength:3}},patternProperties:{'name':{type:'string',maxLength:4}},required:['name'],additionalProperties:false});
  assert.deepEqual(elicitationContent(schema,{value:{name:'okay'}}),{value:{name:'okay'}});
  for(const name of ['ab','large'])assert.throws(()=>elicitationContent(schema,{value:{name}}));
  const required=form({type:'object',patternProperties:{'^key-':{type:'integer'}},required:['key-one'],additionalProperties:false});
  assert.deepEqual(required.fields[0].requiredAdditional,['key-one']);assert.deepEqual(elicitationContent(required,{value:{'key-one':0}}),{value:{'key-one':0}});assert.throws(()=>elicitationContent(required,{value:{}}));
});

test('patterned objects allow unmatched values by default and preserve own special keys',()=>{
  const defaults=form({type:'object',patternProperties:{'^number':{type:'integer'}}});
  assert.deepEqual(elicitationContent(defaults,{value:{other:{nested:true}}}),{value:{other:{nested:true}}});
  const special=form({type:'object',patternProperties:{'':true},additionalProperties:false}),value=JSON.parse('{"__proto__":{"safe":true},"constructor":false}');
  const result=elicitationContent(special,{value}).value;assert.deepEqual(result,value);assert.equal(Object.hasOwn(result,'__proto__'),true);assert.equal(Object.getPrototypeOf(result),Object.prototype);
  assert.throws(()=>elicitationContent(form({type:'object',patternProperties:{'^blocked':false},additionalProperties:true}),{value:{blocked:null}}));
});

test('root patterns and local references keep the original object response shape',()=>{
  const schema=normalizeElicitation({serverName:'fixture',message:'root patterns',mode:'openai/form',requestedSchema:{type:'object',$defs:{count:{type:'integer',minimum:0}},patternProperties:{'^count':{$ref:'#/$defs/count'}},additionalProperties:false}});
  assert.equal(schema.rootObject,true);assert.deepEqual(elicitationContent(schema,{countOne:2}),{countOne:2});assert.throws(()=>elicitationContent(schema,{countOne:-1}));
});

test('partial object conditions apply patterns without restricting unrelated base fields',()=>{
  const schema=form({type:'object',additionalProperties:true,if:{required:['count'],patternProperties:{'^count':{type:'integer',minimum:1}}},then:{required:['note']}});
  assert.deepEqual(elicitationContent(schema,{value:{count:1,note:'ok',other:true}}),{value:{count:1,note:'ok',other:true}});assert.throws(()=>elicitationContent(schema,{value:{count:1}}));
  assert.deepEqual(elicitationContent(schema,{value:{count:0}}),{value:{count:0}});
});

test('patterned key schema limits and malformed conditions are rejected',()=>{
  for(const patternProperties of [null,[],{'[':true},Object.fromEntries(Array.from({length:21},(_,index)=>['pattern'+index,true]))])assert.throws(()=>form({type:'object',patternProperties}));
  const schema=form({type:'object',patternProperties:{'':true},additionalProperties:false});assert.throws(()=>elicitationContent(schema,{value:Object.fromEntries(Array.from({length:21},(_,index)=>['key'+index,index]))}));
  assert.throws(()=>normalizeElicitation({serverName:'fixture',message:'ordinary',mode:'form',requestedSchema:{type:'object',patternProperties:{'':true}}}));
});

test('key pattern timeout cannot turn an anyOf failure into a successful fallback',()=>{
  const schema=form({anyOf:[{type:'object',patternProperties:{'':true},additionalProperties:false},{type:'object',additionalProperties:true}]}),original=Script.prototype.runInNewContext;
  Script.prototype.runInNewContext=function(){throw new Error('fixture timeout');};
  try{assert.throws(()=>elicitationContent(schema,{value:{key:1}}),/정규식/);}finally{Script.prototype.runInNewContext=original;}
});
