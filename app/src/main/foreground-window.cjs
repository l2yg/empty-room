const { spawn } = require('node:child_process');
const path = require('node:path');
const { app, screen } = require('electron');

class ForegroundWindow {
  constructor() {this.bounds=null;this.updated=0;this.started=false;}
  start() {
    if(this.started||process.platform!=='win32')return;
    this.started=true;
    const executable=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const script=app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked','src','main','foreground-window.ps1'):path.join(__dirname,'foreground-window.ps1');
    const child=spawn(executable,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-OwnerProcessId',String(process.pid)],{windowsHide:true,stdio:['ignore','pipe','ignore']});
    this.child=child;let pending='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',data=>{
      if(this.child!==child)return;
      pending+=data;
      if(pending.length>8192){pending='';this.bounds=null;return;}
      let end;
      while((end=pending.indexOf('\n'))>=0){
        const line=pending.slice(0,end).trim();pending=pending.slice(end+1);
        try {
          const value=JSON.parse(line);
          this.bounds=value&&['x','y','width','height'].every(key=>Number.isInteger(value[key]))&&value.width>0&&value.height>0?screen.screenToDipRect(null,value):null;
          this.updated=Date.now();
        }catch{this.bounds=null;}
      }
    });
    const unavailable=()=>{if(this.child===child){this.bounds=null;this.updated=0;}};
    child.on('error',unavailable);child.on('exit',unavailable);
  }
  current() {return Date.now()-this.updated<1000?this.bounds:null;}
  close() {this.child?.kill();this.child=null;this.bounds=null;this.updated=0;this.started=false;}
}

module.exports={ForegroundWindow};
