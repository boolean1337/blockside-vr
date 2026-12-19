'use strict';
const {WebSocketServer}=require('ws'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const dir=process.env.BLOCKSIDE_DATA||__dirname,clients=new Set();
fs.mkdirSync(dir,{recursive:true});
const db=path.join(dir,'players.json');
const accounts=fs.existsSync(db)?JSON.parse(fs.readFileSync(db,'utf8')):[];
const save=()=>{fs.writeFileSync(db+'.tmp',JSON.stringify(accounts,null,2));fs.renameSync(db+'.tmp',db)};
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const rooms=['sandbox','monster','infection'].map((name,i)=>({name,i,users:new Set(),phase:'wait',until:0,scan:0,round:0,items:new Map()}));
const server=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/plain'});res.end('Blockside VR online')});
const wss=new WebSocketServer({server,maxPayload:12288,perMessageDeflate:false});
const send=(c,m)=>{if(c.readyState===1&&c.bufferedAmount<131072)c.send(Buffer.isBuffer(m)?m:JSON.stringify(m))};
const cast=(r,m,except)=>{for(const c of r.users)if(c!==except)send(c,m)};
const distance=(a,b)=>Math.hypot(...a.slice(0,3).map((v,i)=>v-b[i]));
const zones=[[-12,20,-7],[12,20,7],[12,20,-7],[-12,20,7],[0,20,9],[0,20,-9],[-8,17.6,1],[9,17.6,-4]];
const pick=a=>a[Math.floor(Math.random()*a.length)];
function spawn(c,pos){c.spawn=pos;c.pose=null;send(c,{t:'spawn',pos})}
function unpin(c){
 if(c?.held){c.held.carrier=null;c.held=null}
 if(c?.carrier){c.carrier.held=null;c.carrier=null}
}
function swordPoint(p,i,len){
 const k=26+17*i+8,[x,y,z,qx,qy,qz,qw]=p.slice(k,k+7);
 return [x+2*len*(qx*qy-qz*qw),y+len*(1-2*(qx*qx+qz*qz)),z+2*len*(qy*qz+qx*qw)]
}
function hold(c,o,i){
 if(!o?.pose||!c.pose||!c.account.rank||!c.hp||c.role!=='monster'||o.role!=='human'||!o.hp||c.held||o.carrier||![0,1].includes(i))return;
 if(c.room.i&&c.room.phase!=='play')return;
 if(c.pose[22+i]!==2||c.pose[41+17*i]!==1||distance(c.pose.slice(34+17*i),c.pose.slice(7+6*i))>.42)return;
 const center=o.pose.slice(0,3);center[1]-=.35*o.size;
 if(distance(swordPoint(c.pose,i,.68),center)>.61*o.size)return;
 c.hand=i;c.held=o;o.carrier=c;state(c.room)
}
function releaseItem(r,index,item){
 item.owner=0;item.until=0;item.m.grab=false;item.m.by=0;
 if(index===14)item.m.a[12]=-1;
 cast(r,item.m)
}
function replay(c,r){
 for(const item of r.items.values())send(c,item.m);
 if(r.rig){send(c,{t:'rigStart',epoch:r.epoch,driver:r.driver,bot:r.bot});if(r.frame)send(c,r.frame)}
}
const finite=(a,n,b=160)=>Array.isArray(a)&&a.length===n&&a.every(v=>Number.isFinite(v)&&Math.abs(v)<b);
function worldMessage(c,m,r){
 const n=Date.now();
 if(m.t==='prop'&&Number.isInteger(m.i)&&m.i>=0&&m.i<=17&&finite(m.a,20)){
  const old=r.items.get(m.i);
  if(old&&old.owner!==c.id&&old.until>n){if(m.grab)send(c,old.m);return}
  const a=m.a;
  for(let i of [7,8,9])a[i]=Math.max(0,Math.min(1,a[i]));
  if(!Number.isInteger(a[10])||a[10]<-1||a[10]>6||!Number.isInteger(a[11])||a[11]<-1||a[11]>5)return;
  const msg={t:'prop',by:c.id,i:m.i,a,grab:!!m.grab};
  r.items.set(m.i,{owner:c.id,until:n+(msg.grab?1300:0),m:msg});cast(r,msg,c);return
 }
 if(m.t==='resetProps'&&!(n<r.resetAt)){
  r.resetAt=n+800;r.items.clear();cast(r,{t:'resetProps'});return
 }
 if(m.t==='rigStart'&&!(n<r.spawnAt)){
  r.epoch=(r.epoch||0)+1;r.rig=true;r.spawnAt=n+420;r.frame=null;r.driver=c.id;r.lease=0;r.bot=m.bot&&c.account.rank?c.pose?.slice(0,3):null;
  cast(r,{t:'rigStart',epoch:r.epoch,driver:c.id,bot:r.bot});return
 }
 if(!r.rig||m.epoch!==r.epoch)return;
 if(m.t==='control'&&c.role!=='human'&&r.driver!==c.id&&!(n<r.lease)){
  r.driver=c.id;r.lease=n+400;cast(r,{t:'driver',driver:c.id,epoch:r.epoch});return
 }
 if(m.t==='rig'&&c.id===r.driver&&!(n<r.nextFrame)){
  if(!Array.isArray(m.parts)||m.parts.length>34||!m.parts.every(p=>finite(p,7))||!Array.isArray(m.ops)||m.ops.length>40||!m.ops.every(v=>finite(v,7,40))||!finite(m.status,5))return;
  if(!Array.isArray(m.sp)||m.sp.length>8||m.sp.length&&(![0,1].includes(m.sp[0])||!m.sp.slice(1).every(p=>finite(p,7))))return;
  if(m.parts.length!==6+m.ops.filter(v=>v[0]>=0).length)return;
  r.nextFrame=n+28;r.lease=m.busy?n+470:n;
  r.frame={t:'rig',epoch:r.epoch,ops:m.ops,sp:m.sp,parts:m.parts,status:m.status};cast(r,r.frame,c)
 }
}

function info(c){return {id:c.id,name:c.name,rank:c.account.rank,role:c.role,size:c.size,hp:c.hp,fly:c.fly,by:c.carrier?.id,hand:c.carrier?.hand}}
function state(r){
 const n=Date.now();cast(r,{t:'room',users:[...r.users].map(info),phase:r.phase,round:r.round,ms:Math.max(0,r.until-n),scan:r.scan>n,win:r.win})
}
function reset(c){unpin(c);c.hp=3;c.role='human';c.fly=false;c.size=1;c.cool=0;c.stun=0}
function spawnFree(r,c){
 const others=[...r.users].filter(o=>o!==c&&o.hp>0);
 const score=v=>Math.min(...others.map(o=>distance(v,o.pose||o.spawn)));
 let a=zones.filter(z=>score(z)>7);
 return a.length?pick(a):[...zones].sort((a,b)=>score(b)-score(a))[0]
}
function tick(r,n){
 if(!r.users.size)return;
 for(let [i,item] of r.items)if(item.m.grab&&item.until<n)releaseItem(r,i,item);
 for(let c of r.users)if(c.held&&(n-c.lastPose>2400||!c.account.rank||!c.hp||!c.held.hp||c.role!=='monster'||r.i&&r.phase!=='play'))unpin(c);
 if(r.i){
 const users=[...r.users];
 if(users.length<2&&r.phase!=='wait'){
 r.phase='wait';r.scan=r.until=0;r.win='';users.forEach(c=>{reset(c);spawn(c,zones[0])})
 }else if(users.length>=2&&r.phase==='wait'){
 r.phase='roll';r.until=n+4000;r.round++;r.win='';r.scan=0;
 users.forEach(reset);r.hunter=pick(users);r.hunter.role=r.i===2?'infect':'monster';
 }else if(r.phase==='roll'&&n>=r.until){
 r.phase='hide';r.until=n+180000;r.release=n+12000;r.next=n+30000+Math.random()*18000;
 users.forEach((c,i)=>spawn(c,c===r.hunter?[0,26,0]:zones[i%zones.length]))
 }else if(r.phase==='hide'&&n>=r.release){
 r.phase='play';if(r.users.has(r.hunter))spawn(r.hunter,spawnFree(r,r.hunter))
 }else if(r.phase==='play'){
 if(n>=r.next){r.scan=n+2000;r.next=r.scan+30000+Math.random()*17000}
 const live=users.filter(c=>c.hp>0);
 if(!live.some(c=>c.role==='human')||!live.some(c=>c.role!=='human')||n>=r.until){
 r.win=live.some(c=>c.role==='human')?'Survivors':'Monster';r.phase='end';r.until=n+6100;r.scan=0
 }
 }else if(r.phase==='end'&&n>=r.until){r.phase='wait';r.win=''}
 }
 state(r)
}
function leave(c){
 if(!c.room)return;
 unpin(c);const r=c.room;r.users.delete(c);c.room=null;
 for(const [i,p] of r.items)if(p.owner===c.id)releaseItem(r,i,p);
 if(r.rig&&r.driver===c.id){r.driver=[...r.users][0]?.id;r.lease=0;cast(r,{t:'driver',driver:r.driver,epoch:r.epoch})}
 if(!r.users.size){r.phase='wait';r.scan=0;r.items.clear();r.rig=false;r.frame=null;r.win=''}
 else state(r)
}
function hit(c,o,kind){
 const n=Date.now(),r=c.room;
 if(!o?.pose||!c.pose||c===o||o.carrier||c.carrier||o.hp<=0||!c.hp||o.role!=='human'||c.role==='human'||c.cool>n||r.phase!=='play'&&r.i)return;
 const center=o.pose.slice(0,3);center[1]-=.25*o.size;
 const d=Math.min(distance(c.pose.slice(7,10),center),distance(c.pose.slice(13,16),center));
 if(c.role==='infect'){
 if(d>.59*o.size)return;
 o.role='infect';c.cool=n+350
 }else{
 if(!['fist','axe','sword','tear'].includes(kind))return;
 if(kind==='axe'||kind==='sword'){
 if(!c.account.rank||![0,1].some(i=>kind==='axe'?c.pose[22+i]===1&&distance(c.pose.slice(34+17*i),center)<1.17*Math.max(1,o.size):c.pose[22+i]===2&&!c.pose[41+17*i]&&distance(swordPoint(c.pose,i,.48),center)<.98*Math.max(1,o.size)))return
 }
 if(kind!=='axe'&&d>(kind==='sword'?1.2:.81)*Math.max(1,o.size))return;
 c.cool=n+570;
 o.hp=Math.max(0,o.hp-(kind==='fist'?1:3));o.stun=n+1450;
 cast(r,{t:'hurt',id:o.id,by:c.id,kind,hp:o.hp})
 }
 state(r)
}
function message(c,m){
 if(!m||typeof m!=='object')return;
 if(!c.id){
 if(m.t!=='join'||typeof m.key!=='string'||!/^[-a-zA-Z0-9]{32,100}$/.test(m.key))return c.close();
 const key=hash(m.key);let a=accounts.find(a=>a.key===key);
 if(!a){
 if(accounts.length>=50000)return c.close();
 a={key,id:accounts.length+1,rank:accounts.length?'':'OWNER'};accounts.push(a);save()
 }
 if([...clients].some(o=>o.id===a.id))return c.close(4001,'ID in use');
 c.id=a.id;c.account=a;
 c.name=String(m.name||'').replace(/[^a-zA-Zа-яА-Я0-9ёЁ_ -]/g,'').trim().slice(0,18)||'Player '+c.id;
 send(c,{t:'hello',id:c.id,rank:a.rank});return
 }
 if(m.t==='enter'&&Number.isInteger(m.i)&&rooms[m.i]){
 const r=rooms[m.i];if(r.users.size>=12)return send(c,{t:'full'});
 leave(c);c.room=r;r.users.add(c);reset(c);
 if(r.i&&['hide','play'].includes(r.phase))c.hp=0;
 send(c,{t:'entered',i:r.i});const slots=[[0,0,0],[-.86,0,1.3],[.86,0,1.3],[-.88,0,0],[.88,0,0],[-1.95,0,1.33],[2,0,1.55],[-2.8,0,0],[3.6,0,0],[-3.4,0,1.75],[3.5,0,1.75],[0,0,2.1]];
 spawn(c,r.i?spawnFree(r,c):slots.find(v=>[...r.users].every(o=>o===c||distance(o.pose||o.spawn,v)>.8))||slots[r.users.size-1]);state(r);replay(c,r);return
 }
 const r=c.room;if(!r)return;
 if(m.t==='pose'){
 if(!Array.isArray(m.p)||m.p.length!==70||!m.p.every(v=>Number.isFinite(v)&&Math.abs(v)<160))return;
 c.lastPose=Date.now();
 if(!c.account.rank||c.role!=='monster'){m.p[22]=m.p[23]=m.p[25]=0;m.p[20]=-90}
 c.pose=m.p;
 if(c.held&&(m.p[22+c.hand]!==2||m.p[41+17*c.hand]!==1||distance(m.p.slice(34+17*c.hand),m.p.slice(7+6*c.hand))>.55)){unpin(c);state(r)}
 if(c.role==='infect')for(let other of r.users)hit(c,other);
 cast(r,{t:'p',id:c.id,p:c.pose},c);return
 }
 if(!r.i&&['prop','rig','control','rigStart','resetProps'].includes(m.t))return worldMessage(c,m,r);
 if(m.t==='pin')return hold(c,[...r.users].find(o=>o.id===m.id),m.hand);
 if(m.t==='unpin'&&c.held&&c.held.id===m.id){unpin(c);state(r);return}
  if(m.t==='hit')hit(c,[...r.users].find(o=>o.id===m.id),m.kind);
 if(m.t==='role'&&(!r.i||c.account.rank)&&['human','infect','monster'].includes(m.value)){unpin(c);c.role=m.value;c.hp=3;state(r)}
 if(!c.account.rank)return;
 if(m.t==='size'&&[.65,1,1.35,1.7].includes(m.value))c.size=m.value;
 if(m.t==='fly')c.fly=!c.fly;
 if(m.t==='bot'){if(!r.i)return worldMessage(c,{t:'rigStart',bot:true},r);cast(r,{t:'bot',pos:c.pose?.slice(0,3)})}
 if(m.t==='rank'&&c.account.rank==='OWNER'&&Number.isInteger(m.id)&&m.id>1){
 let a=accounts.find(a=>a.id===m.id);
 if(a){a.rank=a.rank?'':'ADMIN';save();for(let x of clients)if(x.id===a.id){x.fly=false;x.size=1;if(x.room)state(x.room)}}
 }
 state(r)
}
wss.on('connection',(c,req)=>{
 const origin=req.headers.origin||'';
 if(!/^(https:\/\/boolean1337\.github\.io|https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|null)$/.test(origin)||clients.size>=48)return c.close();
 initClient(c)
});
function initClient(c){
 if(clients.size>=48)return c.close();
 clients.add(c);
 setTimeout(()=>{if(!c.id)c.terminate()},19000).unref();
 c.alive=true;c.budget=165;c.on('pong',()=>c.alive=true);
 c.on('error',()=>c.terminate());c.on('close',()=>{clients.delete(c);leave(c)});
 c.on('message',(buf,binary)=>{
 if(--c.budget<0)return;
 if(binary){
 if(c.room&&buf.length>=64&&buf.length<=4096&&buf.length%2===0&&c.pose&&c.hp){
 let out=Buffer.alloc(buf.length+4);out.writeUInt32LE(c.id);buf.copy(out,4);
 for(let o of c.room.users)if(o!==c&&o.pose&&distance(c.pose,o.pose)<22)send(o,out)
 }
 }else{let m;try{m=JSON.parse(buf)}catch{return}message(c,m)}
 })
}
setInterval(()=>{for(let c of clients)c.budget=165},1000);
setInterval(()=>{for(let r of rooms)tick(r,Date.now())},333);
setInterval(()=>{for(let c of wss.clients){if(!c.alive)c.terminate();else{c.alive=false;c.ping()}}},25000);
server.listen(Number(process.env.PORT)||8787,'127.0.0.1',()=>{if(process.env.BLOCKSIDE_LOCAL!=='1')require('./rtc.cjs')(dir,initClient);console.log('Blockside   ws://127.0.0.1:'+server.address().port+'   Ctrl+C to stop')});

