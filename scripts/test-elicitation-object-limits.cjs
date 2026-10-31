const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=value=>normalizeElicitation({serverName:'fixture',message:'object limits',mode:'openai/form',requestedSchema:{type:'object',properties:{value},required:['value']}});
test('property limits count fixed and additional own names, including null and false',()=>{
  const schema=form({type:'object',properties:{name:{type:'string'}},additionalProperties:{type:['boolean','null']},minProperties:2,maxProperties:3});
  for(const value of [{name:'ok',enabled:false},{one:null,two:false},{name:'ok',one:null,two:true}])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [{},{name:'ok'},{name:'ok',one:null,two:false,three:true}])assert.throws(()=>elicitationContent(schema,{value}));
});
test('zero maximum permits only an empty object and nullable or scalar alternatives remain separate',()=>{
  const schema=form({type:['object','null'],properties:{name:{type:'string'}},maxProperties:0});
  assert.deepEqual(elicitationContent(schema,{value:{}}),{value:{}});assert.deepEqual(elicitationContent(schema,{value:null}),{value:null});assert.throws(()=>elicitationContent(schema,{value:{name:''}}));
  const union=form({type:['object','boolean'],properties:{name:{type:'string'}},minProperties:1});
  assert.deepEqual(elicitationContent(union,{value:false}),{value:false});assert.throws(()=>elicitationContent(union,{value:{}}));
});
test('impossible bounds and required counts fail before constructing a form',()=>{
  const base={type:'object',properties:{a:{type:'string'},b:{type:'string'}}};
  for(const limits of [{minProperties:-1},{maxProperties:1.5},{minProperties:null},{maxProperties:true},{minProperties:2,maxProperties:1},{minProperties:3},{required:['a','b'],maxProperties:1},{additionalProperties:{type:'string'},required:['a','extra'],maxProperties:1}])assert.throws(()=>form({...base,...limits}));
});
test('large declared maximum does not expand the twenty-additional-key resource bound',()=>{
  const schema=form({type:'object',additionalProperties:{type:'integer'},maxProperties:10000}),value=Object.fromEntries(Array.from({length:20},(_,index)=>['key'+index,index]));
  assert.deepEqual(elicitationContent(schema,{value}),{value});assert.throws(()=>elicitationContent(schema,{value:{...value,overflow:1}}));
  assert.throws(()=>form({type:'object',additionalProperties:{type:'integer'},minProperties:21}));
});
test('root limits count present optional fields while preserving false null and empty strings',()=>{
  const normalize=(limits={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'root limits',mode,requestedSchema:{type:'object',properties:{name:{type:'string'},enabled:{type:'boolean'},nothing:{type:'null'}},...limits}});
  const schema=normalize({minProperties:1,maxProperties:2});
  for(const value of [{name:''},{enabled:false},{nothing:null},{name:'',enabled:false}])assert.deepEqual(elicitationContent(schema,value),value);
  for(const value of [{},{name:'',enabled:false,nothing:null},{unknown:true}])assert.throws(()=>elicitationContent(schema,value));
  assert.throws(()=>normalize({minProperties:4}));assert.throws(()=>normalize({required:['name','enabled'],maxProperties:1}));assert.throws(()=>normalize({maxProperties:null}));
  assert.throws(()=>normalize({minProperties:0},'form'));
});
test('root maximum zero and schemas without root limits retain their distinct contracts',()=>{
  const source={serverName:'fixture',message:'empty root',mode:'openai/form',requestedSchema:{type:'object',properties:{name:{type:'string'}},maxProperties:0}};
  const schema=normalizeElicitation(source);assert.deepEqual(elicitationContent(schema,{}),{});assert.throws(()=>elicitationContent(schema,{name:''}));
  const legacy=normalizeElicitation({...source,requestedSchema:{type:'object',properties:{name:{type:'string'}}}});
  assert.equal(Object.hasOwn(legacy,'minProperties'),false);assert.deepEqual(elicitationContent(legacy,{name:''}),{name:''});
});
