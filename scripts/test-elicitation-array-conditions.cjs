const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=value=>normalizeElicitation({serverName:'fixture',message:'array conditions',mode:'openai/form',requestedSchema:{type:'object',properties:{value},required:['value']}});

test('array conditions apply length uniqueness and partial homogeneous item bounds',()=>{
  const schema=form({type:'array',items:{type:'integer'},if:{minItems:2},then:{uniqueItems:true},else:{items:{maximum:0}}});
  for(const value of [[],[0],[-1],[1,2]])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [[1],[1,1],['0']])assert.throws(()=>elicitationContent(schema,{value}));
  const excluded=form({type:'array',items:{type:'integer'},not:{minItems:1,maxItems:1}});
  for(const value of [[],[1,2]])assert.deepEqual(elicitationContent(excluded,{value}),{value});
  assert.throws(()=>elicitationContent(excluded,{value:[1]}));
});

test('partial positional schemas do not require absent positions and may forbid remaining items',()=>{
  const tuple=form({type:'array',prefixItems:[{type:'integer'},{type:'string'}],items:false,if:{minItems:1},then:{prefixItems:[{minimum:0},{minLength:2}],items:false}});
  for(const value of [[],[1],[1,'ok']])assert.deepEqual(elicitationContent(tuple,{value}),{value});
  for(const value of [[-1],[1,'x']])assert.throws(()=>elicitationContent(tuple,{value}));
  const single=form({type:'array',items:{type:'integer'},if:{minItems:1},then:{prefixItems:[{minimum:0}],items:false}});
  assert.deepEqual(elicitationContent(single,{value:[1]}),{value:[1]});assert.throws(()=>elicitationContent(single,{value:[1,2]}));
});

test('nested object array predicates retain the rest of the object',()=>{
  const schema=form({type:'object',properties:{values:{type:'array',items:{type:'integer'}},name:{type:'string'}},required:['values','name'],additionalProperties:false,if:{properties:{values:{minItems:2}}},then:{properties:{values:{uniqueItems:true}}}});
  const value={values:[1,2],name:'retained'};assert.deepEqual(elicitationContent(schema,{value}),{value});
  assert.throws(()=>elicitationContent(schema,{value:{values:[1,1],name:'retained'}}));
});

test('array duplicate comparison ignores object property insertion order',()=>{
  const schema=form({type:'array',items:{type:'object',properties:{a:{type:'integer'},b:{type:'integer'}},required:['a','b'],additionalProperties:false},not:{uniqueItems:false},if:{minItems:1},then:{uniqueItems:true}});
  // not with uniqueItems:false matches every valid array, so it excludes all values.
  assert.throws(()=>elicitationContent(schema,{value:[{a:1,b:2}]}));
  const unique=form({type:'array',items:{type:'object',properties:{a:{type:'integer'},b:{type:'integer'}},required:['a','b'],additionalProperties:false},if:{minItems:1},then:{uniqueItems:true}});
  assert.throws(()=>elicitationContent(unique,{value:[{a:1,b:2},{b:2,a:1}]}));
});

test('malformed array predicates and unknown tuple item types remain rejected',()=>{
  for(const then of [{minItems:-1},{minItems:101},{maxItems:1.5},{uniqueItems:null},{prefixItems:null},{items:null},{contains:{type:'integer'},maxContains:-1}])assert.throws(()=>form({type:'array',items:{type:'integer'},if:{minItems:1},then}));
  assert.throws(()=>form({type:'array',prefixItems:[{type:'integer'},{type:'string'}],items:false,if:{minItems:1},then:{items:{minimum:0}}}));
});

test('contains counts matching positions including repeated values and honors zero minimum',()=>{
  const schema=form({type:'array',items:{type:'integer'},contains:{minimum:0},minContains:2,maxContains:3});
  for(const value of [[1,1],[0,2,-1],[1,2,3]])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [[],[-1],[1,-1],[1,2,3,4]])assert.throws(()=>elicitationContent(schema,{value}));
  const absent=form({type:'array',items:{type:'integer'},contains:{minimum:0},minContains:0,maxContains:0});
  for(const value of [[],[-1,-2]])assert.deepEqual(elicitationContent(absent,{value}),{value});
  assert.throws(()=>elicitationContent(absent,{value:[0]}));
});

test('contains works in conditional object-item predicates and defaults to one match',()=>{
  const objects=form({type:'array',items:{type:'object',properties:{enabled:{type:'boolean'},name:{type:'string'}},required:['enabled','name'],additionalProperties:false},contains:{properties:{enabled:{const:true}}}});
  const value=[{enabled:false,name:'kept'},{enabled:true,name:'also kept'}];assert.deepEqual(elicitationContent(objects,{value}),{value});
  assert.throws(()=>elicitationContent(objects,{value:[{enabled:false,name:'kept'}]}));
  const conditional=form({type:'array',items:{type:'integer'},if:{minItems:1},then:{contains:{minimum:1}}});
  assert.deepEqual(elicitationContent(conditional,{value:[-1,2]}),{value:[-1,2]});assert.throws(()=>elicitationContent(conditional,{value:[-1,0]}));
});

test('invalid contains bounds and missing predicates fail closed',()=>{
  for(const extra of [{minContains:-1},{minContains:1.5},{minContains:3,maxContains:2},{minContains:101},{maxContains:null}])assert.throws(()=>form({type:'array',items:{type:'integer'},contains:{minimum:0},...extra}));
  assert.throws(()=>form({type:'array',items:{type:'integer'},if:{minItems:1},then:{minContains:0}}));
});
