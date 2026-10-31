const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(schema,mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'references',mode,requestedSchema:schema});
const schema=(definitions,properties)=>({type:'object',$defs:definitions,properties,required:Object.keys(properties)});
test('local definitions resolve in properties and array items without changing the original schema',()=>{
  const source=schema({count:{type:'integer',exclusiveMinimum:0},group:{type:'object',properties:{count:{$ref:'#/$defs/count'}},required:['count']}},{group:{$ref:'#/$defs/group',title:'그룹'},counts:{type:'array',items:{$ref:'#/$defs/count'}}});
  const original=structuredClone(source),normalized=form(source);assert.deepEqual(source,original);assert.equal(normalized.fields[0].label,'그룹');
  assert.deepEqual(elicitationContent(normalized,{group:{count:1},counts:[1,2]}),{group:{count:1},counts:[1,2]});assert.throws(()=>elicitationContent(normalized,{group:{count:0},counts:[1]}));
});
test('JSON pointer escaped names and own properties resolve without prototype lookup',()=>{
  const definitions=JSON.parse('{"a/b~c":{"type":["string","null"]},"__proto__":{"type":"boolean"}}');
  const normalized=form(schema(definitions,{value:{$ref:'#/$defs/a~1b~0c'},own:{$ref:'#/$defs/__proto__'}}));assert.deepEqual(elicitationContent(normalized,{value:null,own:false}),{value:null,own:false});
  assert.throws(()=>form(schema({}, {value:{$ref:'#/$defs/toString'}})));
});
test('external, cyclic, missing and constraint sibling references fail closed',()=>{
  for(const reference of ['https://example.test/schema','#/properties/value','#/$defs/missing','#/$defs/a~2b','#/$defs/%ZZ'])assert.throws(()=>form(schema({},{value:{$ref:reference}})));
  assert.throws(()=>form(schema({a:{$ref:'#/$defs/b'},b:{$ref:'#/$defs/a'}},{value:{$ref:'#/$defs/a'}})));
  assert.throws(()=>form(schema({a:{type:'number'}},{value:{$ref:'#/$defs/a',minimum:2}})));
  assert.throws(()=>form(schema({a:{type:'string'}},{value:{$ref:'#/$defs/a'}}),'form'));
});
test('bounded reference chains and schema size cannot bypass existing field limits',()=>{
  assert.throws(()=>form({type:'object',properties:{},$defs:null}));
  const definitions={end:{type:'string'}};for(let index=0;index<15;index++)definitions['a'+index]={$ref:'#/$defs/'+(index===14?'end':'a'+(index+1))};
  assert.throws(()=>form(schema(definitions,{value:{$ref:'#/$defs/a0'}})));
  assert.throws(()=>form(schema({a:{type:'string',description:'x'.repeat(256*1024)}},{value:{$ref:'#/$defs/a'}})));
  const group={type:'object',properties:Object.fromEntries(Array.from({length:40},(_,index)=>['field'+index,{type:'string'}]))};assert.throws(()=>form(schema({group},{a:{$ref:'#/$defs/group'},b:{$ref:'#/$defs/group'},c:{$ref:'#/$defs/group'}})));
});
