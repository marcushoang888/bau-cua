// WebSocket game server for the Bau Cua group game. The pages are on Netlify, and so is the ledger's storage.
const http=require('http'),fs=require('fs'),path=require('path'),{randomInt,randomUUID,timingSafeEqual,createHash}=require('crypto'),{WebSocketServer}=require('ws');
const{makeLedger}=require('./ledger.js'),{makeHub}=require('./game.js');
const{LEDGER_URL,LEDGER_KEY,GROUP_CODE,RENDER,PORT=3000,LEDGER_FILE,LEDGER_SINCE}=process.env;
const since=LEDGER_SINCE?Date.parse(LEDGER_SINCE):0;if(!(since>=0&&since<=Date.now()))throw new Error('LEDGER_SINCE must be a past time, like 2026-01-31T12:00:00Z');
if(!GROUP_CODE)throw new Error('Set GROUP_CODE, the code the group types once on each device');
if(RENDER&&!(LEDGER_URL&&LEDGER_KEY))throw new Error('Set LEDGER_URL and LEDGER_KEY, or debts would be lost at every restart');

// ---- storage: a small Netlify function in production, a file when run on a computer
const call=async(method,body)=>{const r=await fetch(LEDGER_URL,{method,headers:{'x-ledger-key':LEDGER_KEY,'content-type':'application/json'},body:body&&JSON.stringify(body),signal:AbortSignal.timeout(20000)});if(!r.ok)throw new Error(`storage answered ${r.status}`);return method=='GET'?r.json():null};
const file={read:()=>{try{return JSON.parse(fs.readFileSync(LEDGER_FILE))}catch{return{}}},write(x){const a=file.read();a[x.id]=x;fs.writeFileSync(LEDGER_FILE+'.tmp',JSON.stringify(a));fs.renameSync(LEDGER_FILE+'.tmp',LEDGER_FILE)}};
const disk=LEDGER_URL?{load:async()=>(await call('GET')).items,save:x=>call('PUT',x)}:LEDGER_FILE?{load:async()=>Object.values(file.read()),save:async x=>file.write(x)}:{load:async()=>[],save:async()=>{}};

// ---- the group code, with a brake on guessing
const same=(a,b)=>timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
const bad=new Map();setInterval(()=>bad.clear(),3600e3).unref();
function tryCode(code,ip){
  if(typeof code!='string'||!code)return'code';
  if((bad.get(ip)||0)>=12||(bad.get('*')||0)>=400)return'slow';
  if(same(code.replace(/\s/g,''),GROUP_CODE))return true;
  for(const k of[ip,'*'])bad.set(k,(bad.get(k)||0)+1);return'code';
}

const ROOT=path.join(__dirname,'..','site'),LOCAL=!RENDER&&fs.existsSync(ROOT);
const TYPES={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css',webp:'image/webp',mp3:'audio/mpeg',woff2:'font/woff2'};
(async()=>{
  let items;for(let i=0;;i++){try{items=await disk.load();break}catch(e){console.error('ledger not loaded yet:',e.message);if(i>20)process.exit(1);await new Promise(r=>setTimeout(r,Math.min(10000,1000*(i+1))))}}
  if(LEDGER_URL){ // prove that writing works before anyone plays for money
    for(let i=0;;i++)try{
      const mark={k:'check',id:'check-000',at:Date.now()};await disk.save(mark);const back=(await disk.load()).find(x=>x.id==mark.id);
      if(back?.at!=mark.at)throw new Error('storage did not return what was written');console.log('ledger storage: write and read OK');break
    }catch(e){if(i>8)throw e;console.error('storage check failed, trying again:',e.message);await new Promise(r=>setTimeout(r,1000))}
  }
  let hub;const ledger=makeLedger({since,items,save:disk.save,onSaved:()=>hub?.refresh()});
  hub=makeHub({randomInt,newId:()=>randomUUID(),ledger,tryCode});console.log(`ledger loaded: ${ledger.size} items, ${ledger.aside} from before the fresh start left out`);
  const server=http.createServer((q,s)=>{
    const p=q.url.split('?')[0];
    if(p=='/health'||(p=='/'&&!LOCAL)){s.writeHead(200,{'content-type':'text/plain'});return s.end(`ok, storage ${LEDGER_URL?'connected':'local'}, ${ledger.waiting} waiting to save`)}
    const f=path.join(ROOT,path.basename(p=='/'?'play.html':p=='/host'?'host.html':p));
    if(!LOCAL||!fs.existsSync(f)){s.writeHead(404);return s.end()}
    s.writeHead(200,{'content-type':TYPES[path.extname(f).slice(1)]||'text/plain'});fs.createReadStream(f).pipe(s);
  });
  const wss=new WebSocketServer({server,path:'/ws',maxPayload:2*1024*1024});
  wss.on('connection',(ws,q)=>{
    const ip=String(q.headers['x-forwarded-for']||q.socket.remoteAddress).split(',')[0].trim();
    const c=hub.connect(o=>{if(ws.readyState==1)ws.send(JSON.stringify(o))},()=>ws.close(),ip);
    let n=0,since=Date.now();ws.alive=true;
    ws.on('message',d=>{ws.alive=true;const t=Date.now();if(t-since>1000){since=t;n=0}if(++n>40)return;let m;try{m=JSON.parse(d)}catch{return}try{c.recv(m)}catch(e){console.error(e)}});
    ws.on('pong',()=>ws.alive=true);ws.on('error',()=>{});ws.on('close',()=>c.gone());
  });
  setInterval(()=>{for(const ws of wss.clients){if(!ws.alive){ws.terminate();continue}ws.alive=false;ws.ping()}},30000).unref();
  setInterval(()=>hub.sweep(),600000).unref();
  // let results that are still being stored finish before the host stops this server
  process.on('SIGTERM',async()=>{const t=Date.now();ledger.hurry();while(ledger.waiting&&Date.now()-t<25000)await new Promise(r=>setTimeout(r,200));process.exit(0)});
  server.listen(PORT,'0.0.0.0',()=>console.log('Bau Cua on '+PORT));
})().catch(e=>{console.error(e);process.exit(1)});
