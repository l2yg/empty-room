const test=require('node:test');
const assert=require('node:assert/strict');
const {parse}=require('../app/src/renderer/workspace-elicitation-json.js');

test('JSON parser rejects duplicate decoded keys in the same object at any depth',()=>{
  for(const source of ['{"a":1,"a":2}','{"outer":{"a":1,"a":2}}','[{"a":1,"a":2}]','{"a":1,"\\u0061":2}','{"":null,"":false}','{"__proto__":1,"__proto__":2}'])assert.throws(()=>parse(source),/중복/);
});

test('keys in different scopes and punctuation inside strings remain unchanged',()=>{
  for(const source of ['{"a":1,"nested":{"a":2}}','[{"a":1},{"a":2}]','{"text":"{\\"a\\":1,\\"a\\":2}","a":3}','{"a":"a","b":"a"}','{"a\\"b":1,"a\\\\b":2}'])assert.deepEqual(parse(source),JSON.parse(source));
});

test('JSON parser preserves primitive types and special object keys',()=>{
  for(const source of ['null','false','0','""','[]','{}','{"__proto__":{"data":true},"":null}'])assert.deepEqual(parse(source),JSON.parse(source));
  assert.equal(Object.getPrototypeOf(parse('{"__proto__":false}')),Object.prototype);
});

test('invalid syntax and excessive raw text are rejected before producing a value',()=>{
  for(const source of ['',undefined,'{"a":1,}','[1,]','{"a":"unterminated}','x'.repeat(131073)])assert.throws(()=>parse(source));
});
