const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
function form(source,mode='openai/form'){return normalizeElicitation({serverName:'fixture',message:'number',mode,requestedSchema:{type:'object',properties:{value:{type:'number',...source}},required:['value']}});}
test('extended numeric exclusive bounds are checked at the host including nested arrays',()=>{
  const schema=form({minimum:0,exclusiveMinimum:1,maximum:5,exclusiveMaximum:4});
  for(const value of [1,4,0,5,NaN,Infinity,'2',null])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(elicitationContent(schema,{value:2}),{value:2});
  const nested=form({type:'array',items:{type:'integer',exclusiveMinimum:0,exclusiveMaximum:3}});
  assert.deepEqual(elicitationContent(nested,{value:[1,2]}),{value:[1,2]});assert.throws(()=>elicitationContent(nested,{value:[1,3]}));
});
test('decimal multiples avoid binary rounding and handle signed, scientific and tiny finite numbers',()=>{
  for(const [divisor,valid,invalid] of [[0.1,[0,0.3,-0.3],[0.31]],[0.25,[0.5,-0.75],[0.3]],[1e-7,[3e-7,-2e-7],[3.1e-7]],[5e-324,[5e-324,1e-323],[]],[2,[2,4,-2],[3]]]){
    const schema=form({multipleOf:divisor});for(const value of valid)assert.deepEqual(elicitationContent(schema,{value}),{value});for(const value of invalid)assert.throws(()=>elicitationContent(schema,{value}));
  }
});
test('invalid and impossible numeric constraints fail closed without broadening ordinary forms',()=>{
  for(const source of [{multipleOf:0},{multipleOf:-1},{multipleOf:null},{exclusiveMinimum:true},{exclusiveMaximum:Infinity},{minimum:2,exclusiveMaximum:2},{exclusiveMinimum:2,maximum:2},{exclusiveMinimum:3,exclusiveMaximum:2}])assert.throws(()=>form(source));
  assert.throws(()=>form({multipleOf:0.1},'form'));assert.doesNotThrow(()=>form({minimum:1,maximum:1}));
});
