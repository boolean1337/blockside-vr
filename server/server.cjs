'use strict';
const {WebSocketServer}=require('ws'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const db=path.join(__dirname,'players.json');
const accounts=fs.existsSync(db)?JSON.parse(fs.readFileSync(db,'utf8')):[];
const save=()=>{fs.writeFileSync(db+'.tmp',JSON.stringify(accounts,null,2));fs.renameSync(db+'.tmp',db)};
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const rooms=['sandbox','monster','infection'].map((name,i)=>({name,i,users:new Set(),phase:'wait',until:0,scan:0,round:0,items:new Map()}));
const server=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/plain'});res.end('Blockside VR online')});
const wss=new WebSocketServer({server,maxPayload:8192,perMessageDeflate:false});
const send=(c,m)=>{if(c.readyState===1&&c.bufferedAmount<131072)c.send(Buffer.isBuffer(m)?m:JSON.stringify(m))};
const cast=(r,m,except)=>{for(const c of r.users)if(c!==except)send(c,m)};
const distance=(a,b)=>Math.hypot(...a.slice(0,3).map((v,i)=>v-b[i]));
const zones=[[-12,20,-7],[12,20,7],[12,20,-7],[-12,20,7],[0,20,9],[0,20,-9],[-8,17.6,1],[9,17.6,-4]];
const pick=a=>a[Math.floor(Math.random()*a.length)];
function spawn(c,pos){c.spawn=pos;c.pose=null;send(c,{t:'spawn',pos})}
function info(c){return {id:c.id,name:c.name,rank:c.account.rank,role:c.role,size:c.size,hp:c.hp,fly:c.fly}}
function state(r){
 const n=Date.now();cast(r,{t:'room',users:[...r.users].map(info),phase:r.phase,round:r.round,ms:Math.max(0,r.until-n),scan:r.scan>n,win:r.win})
}
function reset(c){c.hp=3;c.role='human';c.fly=false;c.size=1;c.cool=0;c.stun=0}
function spawnFree(r,c){
 const others=[...r.users].filter(o=>o!==c&&o.hp>0);
 const score=v=>Math.min(...others.map(o=>distance(v,o.pose||o.spawn)));
 let a=zones.filter(z=>score(z)>7);
 return a.length?pick(a):[...zones].sort((a,b)=>score(b)-score(a))[0]
}
function tick(r,n){
 if(!r.users.size)return;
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
 const r=c.room;r.users.delete(c);c.room=null;
 for(const [i,p] of r.items)if(p.owner===c.id)r.items.delete(i);
 if(!r.users.size){r.phase='wait';r.scan=0;r.items.clear();r.win=''}
 else state(r)
}
function hit(c,o,kind){
 const n=Date.now(),r=c.room;
 if(!o?.pose||!c.pose||c===o||o.hp<=0||!c.hp||o.role!=='human'||c.role==='human'||c.cool>n||r.phase!=='play'&&r.i)return;
 const center=o.pose.slice(0,3);center[1]-=.25*o.size;
 const d=Math.min(distance(c.pose.slice(7,10),center),distance(c.pose.slice(13,16),center));
 if(c.role==='infect'){
 if(d>.59*o.size)return;
 o.role='infect';c.cool=n+350
 }else{
 if(!['fist','axe','sword','tear'].includes(kind))return;
 if((kind==='axe'||kind==='sword')&&!c.account.rank)return;
 if(kind==='axe'){
 let v=c.pose.slice(19,22);
 if(v.length<3||v[1]<-50||distance(v,center)>.97*o.size)return
 }else if(d>(kind==='sword'?1.2:.81)*Math.max(1,o.size))return;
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
 if([...wss.clients].some(o=>o.id===a.id))return c.close(4001,'ID in use');
 c.id=a.id;c.account=a;
 c.name=String(m.name||'').replace(/[^a-zA-Zа-яА-Я0-9ёЁ_ -]/g,'').trim().slice(0,18)||'Player '+c.id;
 send(c,{t:'hello',id:c.id,rank:a.rank});return
 }
 if(m.t==='enter'&&Number.isInteger(m.i)&&rooms[m.i]){
 const r=rooms[m.i];if(r.users.size>=12)return send(c,{t:'full'});
 leave(c);c.room=r;r.users.add(c);reset(c);
 if(r.i&&['hide','play'].includes(r.phase))c.hp=0;
 send(c,{t:'entered',i:r.i});const slots=[[0,0,0],[-.86,0,1.3],[.86,0,1.3],[-.88,0,0],[.88,0,0],[-1.95,0,1.33],[2,0,1.55],[-2.8,0,0],[3.6,0,0],[-3.4,0,1.75],[3.5,0,1.75],[0,0,2.1]];
 spawn(c,r.i?spawnFree(r,c):slots.find(v=>[...r.users].every(o=>o===c||distance(o.pose||o.spawn,v)>.8))||slots[r.users.size-1]);state(r);return
 }
 const r=c.room;if(!r)return;
 if(m.t==='pose'){
 if(!Array.isArray(m.p)||m.p.length!==26||!m.p.every(v=>Number.isFinite(v)&&Math.abs(v)<160))return;
 const prev=c.pose;
 if(!c.account.rank||c.role!=='monster'){m.p[22]=m.p[23]=m.p[25]=0;m.p[20]=-90}
 c.pose=m.p;
 if(c.role==='infect')for(let other of r.users)hit(c,other);
 cast(r,{t:'p',id:c.id,p:c.pose},c);return
 }
 if(m.t==='prop'&&!r.i&&Number.isInteger(m.i)&&m.i>=0&&m.i<14&&Array.isArray(m.a)&&m.a.length===10&&m.a.every(v=>Number.isFinite(v)&&Math.abs(v)<100)){
 let old=r.items.get(m.i),n=Date.now();if(old&&old.owner!==c.id&&old.until>n)return;
 r.items.set(m.i,{owner:c.id,until:n+300});cast(r,{t:'prop',i:m.i,a:m.a},c);return
 }
 if(m.t==='hit')hit(c,[...r.users].find(o=>o.id===m.id),m.kind);
 if(m.t==='role'&&(!r.i||c.account.rank)&&['human','infect','monster'].includes(m.value)){c.role=m.value;c.hp=3;state(r)}
 if(!c.account.rank)return;
 if(m.t==='size'&&[.65,1,1.35,1.7].includes(m.value))c.size=m.value;
 if(m.t==='fly')c.fly=!c.fly;
 if(m.t==='bot')cast(r,{t:'bot',pos:c.pose?.slice(0,3)});
 if(m.t==='rank'&&c.account.rank==='OWNER'&&Number.isInteger(m.id)&&m.id>1){
 let a=accounts.find(a=>a.id===m.id);
 if(a){a.rank=a.rank?'':'ADMIN';save();for(let x of wss.clients)if(x.id===a.id){x.fly=false;x.size=1;if(x.room)state(x.room)}}
 }
 state(r)
}
wss.on('connection',(c,req)=>{
 const origin=req.headers.origin||'';
 if(!/^(https:\/\/boolean1337\.github\.io|https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|null)$/.test(origin)||wss.clients.size>48)return c.close();
 c.alive=true;c.budget=110;c.on('pong',()=>c.alive=true);
 c.on('error',()=>c.terminate());c.on('close',()=>leave(c));
 c.on('message',(buf,binary)=>{
 if(--c.budget<0)return;
 if(binary){
 if(c.room&&buf.length>=64&&buf.length<=4096&&buf.length%2===0&&c.pose&&c.hp){
 let out=Buffer.alloc(buf.length+4);out.writeUInt32LE(c.id);buf.copy(out,4);
 for(let o of c.room.users)if(o!==c&&o.pose&&distance(c.pose,o.pose)<22)send(o,out)
 }
 }else{let m;try{m=JSON.parse(buf)}catch{return}message(c,m)}
 })
});
setInterval(()=>{for(let c of wss.clients)c.budget=110},1000);
setInterval(()=>{for(let r of rooms)tick(r,Date.now())},333);
setInterval(()=>{for(let c of wss.clients){if(!c.alive||!c.id)c.terminate();else{c.alive=false;c.ping()}}},25000);
server.listen(Number(process.env.PORT)||8787,'127.0.0.1',()=>console.log('Blockside   ws://127.0.0.1:'+server.address().port+'   Ctrl+C to stop'));

