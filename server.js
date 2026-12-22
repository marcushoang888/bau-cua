// WebSocket game server for Bau Cua. The player and host pages are on Netlify.
const http=require('http'),{randomInt}=require('crypto'),{WebSocketServer}=require('ws');
const {makeHub}=require('./game.js');
const server=http.createServer((q,s)=>{
  const ok=['/','/health'].includes(q.url.split('?')[0]);
  s.writeHead(ok?200:404,{'content-type':'text/plain','access-control-allow-origin':'*'});s.end(ok?'ok':'Not found');
});
const hub=makeHub({randomInt}),wss=new WebSocketServer({server,path:'/ws',maxPayload:64*1024});
wss.on('connection',ws=>{
  const c=hub.connect(o=>{if(ws.readyState==1)ws.send(JSON.stringify(o))},()=>ws.close());
  let n=0,since=Date.now();ws.alive=true;
  ws.on('message',d=>{
    ws.alive=true;const t=Date.now();if(t-since>1000){since=t;n=0}if(++n>40)return; // flood guard
    let m;try{m=JSON.parse(d)}catch{return}c.recv(m);
  });
  ws.on('pong',()=>ws.alive=true);ws.on('error',()=>{});ws.on('close',()=>c.leave());
});
setInterval(()=>{for(const ws of wss.clients){if(!ws.alive){ws.terminate();continue}ws.alive=false;ws.ping()}},30000).unref();
setInterval(()=>hub.sweep(),600000).unref();
const port=process.env.PORT||3000;server.listen(port,'0.0.0.0',()=>console.log('Bau Cua on '+port));
