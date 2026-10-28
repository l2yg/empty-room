const {spawn}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const electron=require('electron');

const root=path.resolve(__dirname,'..');
const data=process.env.EMPTY_ROOM_PREVIEW_DATA||fs.mkdtempSync(path.join(os.tmpdir(),'empty-room-redesign-'));
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(electron,[path.join(root,'app'),'--user-data-dir='+data,'--remote-debugging-port=9338'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
child.stdout.on('data',chunk=>process.stdout.write(chunk));
child.stderr.on('data',chunk=>{const text=chunk.toString();if(/Error|error|DevTools listening/.test(text))process.stderr.write(text);});
child.on('error',error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code||0;});
console.log(JSON.stringify({pid:child.pid,data,cdp:'http://127.0.0.1:9338'}));
