const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(value,extra={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'combined conditions',mode,requestedSchema:{type:'object',properties:{value},required:['value'],...extra}});

test('allOf checks every complete schema without replacing positive bounds',()=>{
  const schema=form({allOf:[{type:'integer',minimum:1},{type:'number',maximum:5,multipleOf:2}]});
  for(const value of [2,4])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [-2,0,1,2.5,6,'2',null])assert.throws(()=>elicitationContent(schema,{value}));
  assert.throws(()=>elicitationContent(form({allOf:[{type:'string'},{type:'number'}]}),{value:'1'}));
});

test('allOf applies references arrays choices and exclusions to the same values',()=>{
  const schema=form({type:'array',items:{allOf:[{$ref:'#/$defs/integer'},{type:'integer',not:{type:'integer',const:3}}]}},{$defs:{integer:{type:'integer',minimum:1}}});
  assert.deepEqual(elicitationContent(schema,{value:[1,2,4]}),{value:[1,2,4]});
  for(const value of [[0],[3],['1']])assert.throws(()=>elicitationContent(schema,{value}));
  const choice=form({allOf:[{anyOf:[{type:'string'},{type:'integer'}]},{type:'string',minLength:2}]});
  assert.deepEqual(elicitationContent(choice,{value:'ok'}),{value:'ok'});assert.throws(()=>elicitationContent(choice,{value:2}));
});

test('root allOf preserves the original object and optional fields stay omitted',()=>{
  const branch=maximum=>({type:'object',properties:{count:{type:'integer',minimum:0,maximum}},required:['count'],additionalProperties:false});
  const root=normalizeElicitation({serverName:'fixture',message:'root intersection',mode:'openai/form',requestedSchema:{type:'object',allOf:[branch(10),branch(3)]}});
  assert.deepEqual(elicitationContent(root,{count:3}),{count:3});assert.throws(()=>elicitationContent(root,{count:4}));
  const optional=form({allOf:[{type:'boolean'},{type:'boolean',const:false}]},{required:[]});
  assert.deepEqual(elicitationContent(optional,{}),{});assert.deepEqual(elicitationContent(optional,{value:false}),{value:false});assert.throws(()=>elicitationContent(optional,{value:true}));
});

test('unsupported intersection siblings partial schemas and excessive branches fail closed',()=>{
  for(const value of [{allOf:[]},{allOf:{}},{allOf:[null]},{allOf:[{type:'string'}],type:'string',unsupported:true},{allOf:Array.from({length:11},()=>({type:'string'}))}])assert.throws(()=>form(value));
  const untyped=form({allOf:[{minimum:1}]});assert.deepEqual(elicitationContent(untyped,{value:'text'}),{value:'text'});assert.throws(()=>elicitationContent(untyped,{value:0}));
  assert.throws(()=>form({allOf:[{type:'string'}]},{},'form'));
  assert.throws(()=>form({allOf:[{$ref:'#/$defs/cycle'}]},{$defs:{cycle:{$ref:'#/$defs/cycle'}}}));
});

test('allOf completes scalar partial constraints from a required typed branch in either order',()=>{
  for(const allOf of [[{type:'string'},{minLength:2,maxLength:4}],[{minLength:2,maxLength:4},{type:'string'}]]){
    const schema=form({allOf});
    for(const value of ['ok','four'])assert.deepEqual(elicitationContent(schema,{value}),{value});
    for(const value of ['', 'x','longer',2,null])assert.throws(()=>elicitationContent(schema,{value}));
  }
  const nested=form({allOf:[{type:'integer'},{not:{minimum:0}}]});
  assert.deepEqual(elicitationContent(nested,{value:-1}),{value:-1});assert.throws(()=>elicitationContent(nested,{value:0}));
});

test('partial object and array intersections use the complete typed input even when it appears last',()=>{
  const array=form({allOf:[{minItems:2,uniqueItems:true},{type:'array',items:{type:'integer'}}]});
  assert.equal(array.fields[0].variants[0].type,'array');
  assert.deepEqual(elicitationContent(array,{value:[1,2]}),{value:[1,2]});
  for(const value of [[1],[1,1]])assert.throws(()=>elicitationContent(array,{value}));
  const schema=normalizeElicitation({serverName:'fixture',message:'root partial intersection',mode:'openai/form',requestedSchema:{type:'object',allOf:[{required:['count']},{type:'object',properties:{count:{type:'integer'},name:{type:'string'}},required:['name'],additionalProperties:false}]}});
  const value={count:0,name:'kept'};assert.deepEqual(elicitationContent(schema,value),value);assert.throws(()=>elicitationContent(schema,{name:'kept'}));
});
