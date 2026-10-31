const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(schema,mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'dependencies',mode,requestedSchema:schema});
test('dependencies are directional and triggered by presence including false null and empty text',()=>{
  const source={type:'object',properties:{enabled:{type:['boolean','null']},reason:{type:'string'}},dependentRequired:{enabled:['reason']}};
  const schema=form(source);
  for(const content of [{},{reason:'alone'},{enabled:false,reason:''},{enabled:null,reason:'why'}])assert.deepEqual(elicitationContent(schema,content),content);
  for(const content of [{enabled:false},{enabled:null},{enabled:true}])assert.throws(()=>elicitationContent(schema,content));
  assert.throws(()=>form(source,'form'));
});
test('transitive and cyclic dependencies require names without recursing forever',()=>{
  const schema=form({type:'object',additionalProperties:{type:'boolean'},dependentRequired:{a:['b'],b:['c'],c:['a']}});
  for(const content of [{},{a:false,b:true,c:false}])assert.deepEqual(elicitationContent(schema,content),content);
  for(const content of [{a:false},{a:false,b:true},{b:true,c:false}])assert.throws(()=>elicitationContent(schema,content));
});
test('special own names trigger only when present and empty requirements are harmless',()=>{
  const schema=form({type:'object',additionalProperties:{type:'string'},dependentRequired:JSON.parse('{"__proto__":["constructor"],"toString":[]}')});
  assert.deepEqual(elicitationContent(schema,{}),{});
  const content=JSON.parse('{"__proto__":"data","constructor":"own"}');assert.deepEqual(elicitationContent(schema,content),content);
  assert.throws(()=>elicitationContent(schema,JSON.parse('{"__proto__":"data"}')));
});
test('always-required closure cannot exceed count or require forbidden additional names',()=>{
  const base={type:'object',properties:{a:{type:'string'},b:{type:'string'},c:{type:'string'}},required:['a'],dependentRequired:{a:['b'],b:['c']}};
  assert.throws(()=>form({...base,maxProperties:2}));
  assert.throws(()=>form({...base,dependentRequired:{a:['unknown']}}));
  const schema=form({...base,maxProperties:3});assert.deepEqual(elicitationContent(schema,{a:'',b:'',c:''}),{a:'',b:'',c:''});
});
test('malformed and excessive dependency rules fail closed',()=>{
  const base={type:'object',properties:{a:{type:'string'}},additionalProperties:{type:'string'}};
  for(const dependentRequired of [null,[],true,{a:'b'},{a:['b','b']},{a:[1]},{'':['a']},{a:['']},{a:Array.from({length:21},(_,index)=>'key'+index)},Object.fromEntries(Array.from({length:21},(_,index)=>['key'+index,[]]))])assert.throws(()=>form({...base,dependentRequired}));
});
