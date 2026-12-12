#!/usr/bin/env node
// Opt in explicitly on each machine. Only manage the dedicated per-user task.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolveHome } from '../src/paths.mjs';

const id = 'io.cskwork.alc-maintain';
const script = fileURLToPath(new URL('maintain.mjs',import.meta.url));
const home = resolveHome();
const command = process.argv[2];
if (!['install','remove','preview'].includes(command)) throw Error('Expected install, remove or preview');
const xml = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
if (process.platform === 'darwin') {
  const domain = 'gui/' + process.getuid();
  const dir = path.join(os.homedir(), 'Library/LaunchAgents');
  const file = path.join(dir,id+'.plist');
  const env = {ALC_HOME:home, PATH:path.dirname(process.execPath)+':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'};
  if (process.env.ALC_OPENCODE_DB) env.ALC_OPENCODE_DB = path.resolve(process.env.ALC_OPENCODE_DB);
  if (process.env.XDG_DATA_HOME) env.XDG_DATA_HOME = path.resolve(process.env.XDG_DATA_HOME);
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${id}</string>
<key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(script)}</string></array>
<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k,v])=>'<key>'+k+'</key><string>'+xml(v)+'</string>').join('')}</dict>
<key>RunAtLoad</key><true/><key>StartInterval</key><integer>300</integer>
<key>ProcessType</key><string>Background</string>
</dict></plist>\n`;
  if (command === 'preview') console.log(body);
  else {
    const ctl = (...args) => execFileSync('/bin/launchctl',args,{stdio:'pipe'}).toString();
    let current;
    try { current = ctl('print',domain+'/'+id); } catch { /* not loaded */ }
    if (current && (!current.includes('path = '+file+'\n') || !current.split('\n').some(s => s.trim() === script)))
      throw Error('Another job owns this label');
    if (command === 'remove') {
      if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile() || fs.readFileSync(file,'utf8') !== body)
        throw Error('Task ownership could not be verified');
      if (current && /state = running/.test(current)) throw Error('Maintenance active. Retry when idle.');
      if (current) ctl('bootout',domain+'/'+id);
      fs.rmSync(file,{force:true});
    } else {
      fs.mkdirSync(dir,{recursive:true});
      if (fs.existsSync(file)) {
        if (fs.readFileSync(file,'utf8') !== body) throw Error('Different task installed. Review and remove it first.');
      } else fs.writeFileSync(file,body,{mode:0o600,flag:'wx'});
      if (!current) ctl('bootstrap',domain,file);
      ctl('print',domain+'/'+id);
    }
  }
} else if (process.platform === 'win32') {
  if (process.env.ALC_HOME || process.env.XDG_DATA_HOME || process.env.ALC_OPENCODE_DB)
    throw Error('For custom paths, schedule maintain.mjs with the same environment.');
  const args = command === 'remove' ? ['/Delete','/TN',id,'/F'] :
    ['/Create','/SC','MINUTE','/MO','5','/TN',id,'/TR','"'+process.execPath+'" "'+script+'"','/IT'];
  if (command === 'preview') console.log(args);
  else {
    if (command === 'remove') {
      const bytes = execFileSync('schtasks.exe',['/Query','/TN',id,'/XML']);
      const task = bytes.toString(bytes.includes(0) ? 'utf16le' : 'utf8');
      const matches = (tag,value) => task.includes('<'+tag+'>'+xml(value)+'</'+tag+'>') ||
        task.includes('<'+tag+'>"'+xml(value)+'"</'+tag+'>');
      if (!matches('Command',process.execPath) || !matches('Arguments',script))
        throw Error('Task ownership could not be verified');
    }
    execFileSync('schtasks.exe',args,{stdio:['ignore','inherit','inherit']});
  }
} else throw Error('Schedule node bin/maintain.mjs every five minutes with your user scheduler.');
