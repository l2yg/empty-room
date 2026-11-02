const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(value,extra={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'excluded conditions',mode,requestedSchema:{type:'object',properties:{value},required:['value'],...extra}});

test('typed exclusions keep positive constraints and reject matching negative schemas',()=>{
  const schema=form({type:'integer',minimum:-10,not:{type:'integer',minimum:0}});
  for(const value of [-10,-1])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [-11,0,1,1.5,'-1',null])assert.throws(()=>elicitationContent(schema,{value}));
  const selected=form({type:'string',enum:['allowed','excluded'],not:{type:'string',const:'excluded'}});
  assert.deepEqual(elicitationContent(selected,{value:'allowed'}),{value:'allowed'});
  assert.throws(()=>elicitationContent(selected,{value:'excluded'}));
});

test('nullable values arrays local references and double negation retain their exact values',()=>{
  const nonnull=form({type:['string','null'],not:{type:'null'}});
  assert.deepEqual(elicitationContent(nonnull,{value:''}),{value:''});assert.throws(()=>elicitationContent(nonnull,{value:null}));
  const array=form({type:'array',items:{type:'integer',not:{$ref:'#/$defs/nonnegative'}}},{$defs:{nonnegative:{type:'integer',minimum:0}}});
  assert.deepEqual(elicitationContent(array,{value:[-1,-2]}),{value:[-1,-2]});assert.throws(()=>elicitationContent(array,{value:[-1,0]}));
  const double=form({type:'integer',not:{type:'integer',not:{type:'integer',minimum:0}}});
  assert.deepEqual(elicitationContent(double,{value:0}),{value:0});assert.throws(()=>elicitationContent(double,{value:-1}));
});

test('root object exclusions return the original object without wrapper keys',()=>{
  const schema=normalizeElicitation({serverName:'fixture',message:'root exclusion',mode:'openai/form',requestedSchema:{type:'object',properties:{enabled:{type:'boolean'}},required:['enabled'],additionalProperties:false,not:{type:'object',properties:{enabled:{type:'boolean',const:true}},required:['enabled'],additionalProperties:false}}});
  assert.deepEqual(elicitationContent(schema,{enabled:false}),{enabled:false});
  for(const value of [{enabled:true},{},[],{value:{enabled:false}}])assert.throws(()=>elicitationContent(schema,value));
});

test('optional omissions stay omitted and unsupported exclusions fail closed',()=>{
  const schema=form({type:'boolean',not:{type:'boolean',const:true}},{required:[]});
  assert.deepEqual(elicitationContent(schema,{}),{});
  assert.deepEqual(elicitationContent(schema,{value:false}),{value:false});
  for(const value of [{type:'string',not:null},{type:'string',not:[]},{type:'string',not:{$ref:'#/$defs/cycle'}}])assert.throws(()=>form(value,{$defs:{cycle:{$ref:'#/$defs/cycle'}}}));
  const irrelevant=form({type:'string',not:{minimum:1}});assert.throws(()=>elicitationContent(irrelevant,{value:'text'}));
  assert.throws(()=>form({type:'string',not:{type:'string'}},{},'form'));
});

test('scalar not predicates inherit only the proven positive type',()=>{
  const schema=form({type:'integer',minimum:-5,not:{minimum:0}});
  assert.deepEqual(elicitationContent(schema,{value:-1}),{value:-1});
  for(const value of [0,2,-6,'-1',null])assert.throws(()=>elicitationContent(schema,{value}));
  const name=form({type:'string',not:{const:'blocked'}});
  assert.deepEqual(elicitationContent(name,{value:'allowed'}),{value:'allowed'});assert.throws(()=>elicitationContent(name,{value:'blocked'}));
  const nullable=form({type:['integer','null'],not:{minimum:0}});
  assert.deepEqual(elicitationContent(nullable,{value:-1}),{value:-1});assert.throws(()=>elicitationContent(nullable,{value:null}));
});

test('partial object not conditions preserve unrelated fields and test key presence',()=>{
  const schema=form({type:'object',properties:{forbidden:{type:'boolean'},name:{type:'string'}},required:['name'],additionalProperties:false,not:{required:['forbidden']}});
  assert.deepEqual(elicitationContent(schema,{value:{name:'retained'}}),{value:{name:'retained'}});
  for(const forbidden of [true,false])assert.throws(()=>elicitationContent(schema,{value:{name:'retained',forbidden}}));
});
