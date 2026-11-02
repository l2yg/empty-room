const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(format,extra={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'string formats',mode,requestedSchema:{type:'object',properties:{value:{type:'string',format,...extra}},required:['value']}});

test('UUID format accepts plain hyphenated text and preserves case without accepting URNs',()=>{
  const schema=form('uuid');
  for(const value of ['f81d4fae-7dec-11d0-a765-00a0c91e6bf6','F81D4FAE-7DEC-11D0-A765-00A0C91E6BF6','00000000-0000-0000-0000-000000000000','ffffffff-ffff-ffff-ffff-ffffffffffff'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['', 'urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6','{f81d4fae-7dec-11d0-a765-00a0c91e6bf6}','f81d4fae7dec11d0a76500a0c91e6bf6','f81d4fae-7dec-11d0-a765-00a0c91e6bfg',' f81d4fae-7dec-11d0-a765-00a0c91e6bf6',null,0])assert.throws(()=>elicitationContent(schema,{value}));
});

test('hostname format checks labels and absolute trailing dots without resolving names',()=>{
  const schema=form('hostname'),long='a'.repeat(63)+'.'+'b'.repeat(63)+'.'+'c'.repeat(63)+'.'+'d'.repeat(61);
  for(const value of ['example.com','EXAMPLE.COM.','localhost','3com.example','xn--bcher-kva.example',long,long+'.'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['', '.', 'example..com','-example.com','example-.com','_service.example','example.com:443','https://example.com','bücher.example','a'.repeat(64)+'.example',long+'x','example.com..',' example.com','example.com\n'])assert.throws(()=>elicitationContent(schema,{value}));
});

test('IP formats retain exact address spelling and reject alternate address families and qualifiers',()=>{
  const ipv4=form('ipv4'),ipv6=form('ipv6');
  for(const value of ['0.0.0.0','127.0.0.1','192.0.2.1','255.255.255.255'])assert.deepEqual(elicitationContent(ipv4,{value}),{value});
  for(const value of ['::','::1','2001:DB8::1','2001:db8:0:0:0:0:0:1','::ffff:192.0.2.1'])assert.deepEqual(elicitationContent(ipv6,{value}),{value});
  for(const value of ['127.000.0.1','256.0.0.1','127.1','0x7f000001','192.0.2.1/24','192.0.2.1:80','::1',' 192.0.2.1'])assert.throws(()=>elicitationContent(ipv4,{value}));
  for(const value of ['192.0.2.1','[::1]','fe80::1%eth0','2001:db8::1/64','2001:::1','::ffff:192.000.2.1','::1 '])assert.throws(()=>elicitationContent(ipv6,{value}));
});

test('extended formats intersect enums and nullable constraints while ordinary form is unchanged',()=>{
  const schema=form('ipv4',{enum:['192.0.2.1','not-an-address']});assert.deepEqual(schema.fields[0].choices.map(choice=>choice.value),['192.0.2.1']);
  const nullable=form('uuid',{type:['string','null']});assert.deepEqual(elicitationContent(nullable,{value:null}),{value:null});
  assert.throws(()=>elicitationContent(form('hostname',{maxLength:3}),{value:'example.com'}));
  for(const format of ['uuid','hostname','ipv4','ipv6'])assert.throws(()=>form(format,{},'form'));
  assert.throws(()=>form('idn-hostname'));
});
