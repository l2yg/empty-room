const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(value,extra={})=>normalizeElicitation({serverName:'fixture',message:'explicit JSON values',mode:'openai/form',requestedSchema:{type:'object',properties:{value},required:['value'],...extra}});

test('true and empty schemas preserve bounded JSON values with exact primitive types',()=>{
  for(const source of [true,{}, {allOf:[true,{}]}]){
    const schema=form(source);
    for(const value of [null,false,0,'',[],{},[null,false,1,'text'],{nested:{list:[1,false,null]}}])assert.deepEqual(elicitationContent(schema,{value}),{value});
  }
});

test('free additional values retain root keys while keeping the twenty-key bound',()=>{
  const schema=normalizeElicitation({serverName:'fixture',message:'root JSON map',mode:'openai/form',requestedSchema:{type:'object',required:['value'],additionalProperties:true}});
  const content={value:{nested:[null,false]},other:'kept'};assert.deepEqual(elicitationContent(schema,content),content);
  const twenty=Object.fromEntries(Array.from({length:20},(_,index)=>[index?'key'+index:'value',null]));assert.deepEqual(elicitationContent(schema,twenty),twenty);
  assert.throws(()=>elicitationContent(schema,{...twenty,overflow:null}));
});

test('free values reject excessive depth values strings and imprecise integers',()=>{
  const schema=form(true);let deep=null;for(let index=0;index<10;index++)deep=[deep];
  for(const value of [deep,Array(1001).fill(0),'x'.repeat(10001),9007199254740992,Infinity,undefined,new Date(0)])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(elicitationContent(schema,{value:9007199254740991}),{value:9007199254740991});
});

test('special JSON object keys remain data and forbidden fields cannot be supplied',()=>{
  const schema=form(true),value=JSON.parse('{"__proto__":{"data":true},"":null}');
  const result=elicitationContent(schema,{value});assert.deepEqual(result,{value});assert.equal(Object.getPrototypeOf(result.value),Object.prototype);
  const forbidden=form(false,{required:[]});assert.deepEqual(elicitationContent(forbidden,{}),{});assert.throws(()=>elicitationContent(forbidden,{value:null}));
});

test('explicit free array items work without changing ordinary form behavior',()=>{
  const schema=form({type:'array',items:true}),value=[null,false,{name:'kept'}];assert.deepEqual(elicitationContent(schema,{value}),{value});
  assert.throws(()=>normalizeElicitation({serverName:'fixture',message:'ordinary form',mode:'form',requestedSchema:{type:'object',properties:{value:true}}}));
});
