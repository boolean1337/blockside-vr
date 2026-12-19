'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{EventEmitter}=require('node:events');
const WebSocket=require('ws');
module.exports=function startRTC(dir,accept){
 const {RTCPeerConnection}=require('@roamhq/wrtc');
 const keyPath=path.join(dir,'identity.pem');
 if(!fs.existsSync(keyPath)){
  const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  fs.writeFileSync(keyPath,pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600,flag:'wx'})
 }
 const privateKey=crypto.createPrivateKey(fs.readFileSync(keyPath));
 const pub=crypto.createPublicKey(privateKey).export({format:'der',type:'spki'}).toString('base64');
 const id='blockside-vr-'+crypto.createHash('sha256').update(pub).digest('hex').slice(0,24);
 const token=crypto.createHash('sha256').update('peer-signaling:').update(fs.readFileSync(keyPath)).digest('hex'), sessions=new Map();
 const iceServers=[{urls:['stun:stun.l.google.com:19302','stun:stun.cloudflare.com:3478']}];
 if(process.env.BLOCKSIDE_TURN)iceServers.unshift(JSON.parse(process.env.BLOCKSIDE_TURN));
 console.log('Server identity',id);
 function offer(src,payload,socket){
  if(sessions.has(src)||sessions.size>=48||payload.type!=='data'||payload.label!=='blockside-v1'||payload.sdp?.type!=='offer'||typeof payload.connectionId!=='string')return;
  const pc=new RTCPeerConnection({iceServers}), {connectionId}=payload;
  const send=(type,body)=>{if(socket.readyState===1)socket.send(JSON.stringify({type,dst:src,payload:{type:'data',connectionId,...body}}))};
  const link=new EventEmitter();
  let dc,closed=false,verified=false,disconnectTimer;
  const timer=setTimeout(()=>end(),22000);
  function end(code){
   if(closed)return;
   closed=true;clearTimeout(timer);clearTimeout(disconnectTimer);sessions.delete(src);
   if(code===4001&&dc?.readyState==='open')dc.send('{"t":"duplicate"}');
   link.readyState=3;link.emit('close');
   try{dc?.close();pc.close()}catch{}
  }
  link.close=link.terminate=end;link.readyState=0;
  Object.defineProperty(link,'bufferedAmount',{get:()=>dc?.bufferedAmount||0});
  link.send=v=>{if(dc?.readyState==='open')try{dc.send(Buffer.isBuffer(v)?Uint8Array.from(v).buffer:v)}catch{end()}};
  pc.oniceconnectionstatechange=()=>{
   if(['failed','closed'].includes(pc.iceConnectionState))end();
   clearTimeout(disconnectTimer);if(pc.iceConnectionState==='disconnected')disconnectTimer=setTimeout(end,9500)
  };
  pc.onicecandidate=({candidate})=>{if(candidate&&!closed)send('CANDIDATE',{candidate:{candidate:candidate.candidate,sdpMid:candidate.sdpMid,sdpMLineIndex:candidate.sdpMLineIndex}})};
  pc.ondatachannel=({channel})=>{
   if(closed||dc||channel.label!=='blockside-v1')return channel.close();
   dc=channel;dc.binaryType='arraybuffer';
   dc.onerror=dc.onclose=()=>end();
   dc.onmessage=({data})=>{
    if(closed)return;
    const binary=typeof data!=='string';
    if((binary?data.byteLength:data.length)>12288)return end();
    if(!verified){
     if(binary||!/^blockside-v1:[0-9a-f-]{36}$/.test(data))return end();
     const sig=crypto.sign('sha256',Buffer.from(data),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
     verified=true;link.readyState=1;accept(link);link.send(sig);return
    }
    link.emit('message',binary?Buffer.from(data):data,binary);
    if(link.id)clearTimeout(timer)
   }
  };
  const remote=pc.setRemoteDescription(payload.sdp);
  sessions.set(src,{connectionId,candidate:c=>remote.then(()=>{if(!closed)return pc.addIceCandidate(c)}).catch(()=>{})});
  remote.then(()=>pc.createAnswer()).then(async answer=>{
   if(closed)return;
   await pc.setLocalDescription(answer);if(!closed)send('ANSWER',{sdp:answer})
  }).catch(()=>end())
 }
 let delay=1500;
 function connect(){
  const socket=new WebSocket('wss://0.peerjs.com/peerjs?key=peerjs&id='+id+'&token='+token+'&version=1.5.5',{maxPayload:65536,handshakeTimeout:13000});
  let alive=true;
  const pulse=setInterval(()=>{if(socket.readyState===1)socket.send('{"type":"HEARTBEAT"}')},5000);
  const ping=setInterval(()=>{if(!alive)return socket.terminate();alive=false;if(socket.readyState===1)socket.ping()},18000);
  socket.on('pong',()=>alive=true);
  socket.on('message',data=>{
   try{
    const {type,src,payload}=JSON.parse(data);
    if(type==='OPEN'){console.log('Blockside internet matchmaking online');delay=1500;return}
    if(type==='ID-TAKEN'||type==='ERROR'){console.warn('Signal',type);return socket.close()}
    if(typeof src!=='string'||!/^bsguest-[a-f0-9-]{36}$/.test(src)||!payload)return;
    if(type==='OFFER')offer(src,payload,socket);
    if(type==='CANDIDATE'){
     let peer=sessions.get(src);if(peer&&peer.connectionId===payload.connectionId&&payload.candidate)peer.candidate(payload.candidate)
    }
   }catch{}
  });
  socket.on('error',e=>console.warn('Matchmaking:',e.message));
  socket.on('close',()=>{clearInterval(pulse);clearInterval(ping);setTimeout(connect,delay);delay=Math.min(30000,delay*2)})
 }
 connect()
};


