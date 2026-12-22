// Game rules and rooms. No network code here: server.js runs it over WebSocket,
// and the preview page runs the same file inside the browser.
(function(root){
const KEYS=['deer','gourd','rooster','fish','crab','shrimp'];
const START=1000,RESCUE=200,ROLL_MS=9500,GRACE_MS=400,MAX_PLAYERS=150,MAX_ROOMS=100,IDLE_MS=2*3600e3;
const int=(v,a,b)=>Number.isInteger(v)&&v>=a&&v<=b;
const cleanName=s=>String(s??'').replace(/[\u0000-\u001f\u007f<>]/g,'').replace(/\s+/g,' ').trim().slice(0,16);
const isId=s=>typeof s=='string'&&/^[\w-]{8,64}$/.test(s);

function makeHub({randomInt}){
  const rooms=new Map();

  function newRoom(pin,key){return{pin,key,phase:'lobby',round:0,secs:20,dice:null,end:0,timer:null,flush:null,host:null,players:new Map(),seq:0,used:Date.now(),auto:0}}
  function create(key){let pin;do pin=String(randomInt(1000,10000));while(rooms.has(pin));const r=newRoom(pin,key);rooms.set(pin,r);return r}

  // after a server restart the host's browser hands the room back
  function restore(s,key){
    if(!s||!/^\d{4}$/.test(s.pin)||rooms.has(s.pin)||!Array.isArray(s.players))return null;
    const r=newRoom(s.pin,key);
    r.round=int(s.round,0,999)?s.round:0;r.secs=int(s.secs,5,120)?s.secs:20;
    r.dice=Array.isArray(s.dice)&&s.dice.length==3&&s.dice.every(d=>KEYS.includes(d))?s.dice:null;
    r.phase=s.phase=='final'?'final':r.dice?'result':'lobby';
    for(const p of s.players.slice(0,MAX_PLAYERS))if(isId(p.id)&&int(p.pts,0,1e12))addPlayer(r,p.id,p.name,p.pts);
    rooms.set(r.pin,r);return r;
  }
  function addPlayer(r,id,name,pts=START){
    let base=cleanName(name)||'Player',nm=base,k=2;const taken=new Set([...r.players.values()].map(p=>p.name.toLowerCase()));
    while(taken.has(nm.toLowerCase()))nm=base.slice(0,13)+' '+k++;
    const p={id,n:++r.seq,name:nm,pts,bets:{},s:0,delta:null,rescued:false,conn:null};r.players.set(id,p);return p;
  }

  const spent=p=>Object.values(p.bets).reduce((a,b)=>a+b,0);
  const ranked=r=>[...r.players.values()].sort((a,b)=>b.pts-a.pts||a.n-b.n);
  const left=r=>r.end?Math.max(0,r.end-Date.now()):0;
  const shownDice=r=>r.phase=='result'||r.phase=='final'?r.dice:null;

  function hostView(r){
    const totals={},heads={};KEYS.forEach(k=>{totals[k]=0;heads[k]=0});
    const players=ranked(r).map(p=>{for(const k in p.bets){totals[k]+=p.bets[k];heads[k]++}
      return{n:p.n,name:p.name,pts:p.pts,on:!!p.conn,bet:spent(p),delta:p.delta}});
    return{t:'host',pin:r.pin,phase:r.phase,round:r.round,secs:r.secs,left:left(r),dice:shownDice(r),totals,heads,players};
  }
  function meView(r,p,order){
    order=order||ranked(r);
    return{t:'me',phase:r.phase,round:r.round,left:left(r),secs:r.secs,name:p.name,pts:p.pts,bets:p.bets,s:p.s,dice:shownDice(r),delta:p.delta,rescued:p.rescued,rank:order.indexOf(p)+1,of:order.length};
  }
  const snap=r=>({t:'snap',data:{pin:r.pin,phase:r.phase,round:r.round,secs:r.secs,dice:shownDice(r),players:[...r.players.values()].map(p=>({id:p.id,name:p.name,pts:p.pts}))}});
  // bets arrive in bursts, so the host screen is refreshed at most 5 times a second
  function toHost(r){if(!r.flush)r.flush=setTimeout(()=>{r.flush=null;r.host?.send(hostView(r))},200)}
  function toAll(r){clearTimeout(r.flush);r.flush=null;const o=ranked(r);r.host?.send(hostView(r));r.host?.send(snap(r));for(const p of o)p.conn?.send(meView(r,p,o))}

  function open(r){
    if(!r.players.size)return;
    clearTimeout(r.timer);r.phase='bet';r.round++;r.dice=null;
    for(const p of r.players.values()){p.bets={};p.s=0;p.delta=null;p.rescued=p.pts<10;if(p.rescued)p.pts=RESCUE}
    r.end=Date.now()+r.secs*1000;r.timer=setTimeout(()=>roll(r),r.secs*1000+GRACE_MS);toAll(r);
  }
  function roll(r){
    if(r.phase!='bet')return;
    clearTimeout(r.timer);r.phase='roll';r.end=Date.now()+ROLL_MS;r.timer=setTimeout(()=>settle(r),ROLL_MS);toAll(r);
  }
  function settle(r){
    r.phase='result';r.end=0;r.dice=[0,0,0].map(()=>KEYS[randomInt(0,6)]);
    for(const p of r.players.values()){
      let d=0;for(const k in p.bets){const hits=r.dice.filter(x=>x==k).length;d+=hits?p.bets[k]*hits:-p.bets[k]}
      p.delta=spent(p)?d:null;p.pts+=d;
    }
    toAll(r);
  }
  function stopTo(r,phase){clearTimeout(r.timer);r.end=0;r.phase=phase;toAll(r)}

  function connect(send,close){
    const conn={send,close};let room=null,me=null,role=null;
    function leave(){
      if(role=='host'&&room?.host==conn)room.host=null;
      if(me&&me.conn==conn){me.conn=null;toHost(room)}
      room=me=role=null;
    }
    function asHost(r){leave();if(r.host&&r.host!=conn){r.host.send({t:'taken'});r.host.close?.()}room=r;role='host';r.host=conn;r.used=Date.now();send(hostView(r));send(snap(r))}
    conn.leave=leave;
    conn.recv=m=>{
      if(!m||typeof m!='object')return;
      if(room)room.used=Date.now();
      if(m.t=='ping')return send({t:'pong'});
      if(m.t=='host'){
        if(!isId(m.key))return;
        let r=rooms.get(String(m.pin));
        if(r&&r.key!=m.key)r=null;
        if(!r&&!m.fresh)r=restore(m.snap,m.key);
        if(!r||m.fresh){if(rooms.size>=MAX_ROOMS)return send({t:'err',code:'busy'});r=create(m.key)}
        return asHost(r);
      }
      if(m.t=='join'){
        const r=rooms.get(String(m.pin));
        if(!r)return send({t:'err',code:'nopin'});
        if(!isId(m.id))return;
        let p=r.players.get(m.id);
        if(!p){
          if(!cleanName(m.name))return send({t:'err',code:'noname'});
          if(r.players.size>=MAX_PLAYERS)return send({t:'err',code:'full'});
          p=addPlayer(r,m.id,m.name);r.host?.send(snap(r));
        }
        leave();if(p.conn&&p.conn!=conn){p.conn.send({t:'taken'});p.conn.close?.()}
        room=r;me=p;role='player';p.conn=conn;r.used=Date.now();
        send(meView(r,p));return toHost(r);
      }
      if(role=='player'&&m.t=='bet'){
        if(room.players.get(me.id)!=me)return;
        const b={};let sum=0,ok=room.phase=='bet'&&m.bets&&typeof m.bets=='object';
        if(ok)for(const k of KEYS){const v=m.bets[k];if(v===undefined||v===0)continue;if(!int(v,1,1e12)){ok=false;break}b[k]=v;sum+=v}
        if(ok&&sum<=me.pts){me.bets=b;toHost(room)}
        me.s=int(m.s,0,1e9)?m.s:me.s;
        return send(meView(room,me));
      }
      if(role=='host'&&room.host==conn){
        if(m.t=='open'&&['lobby','result'].includes(room.phase))open(room);
        else if(m.t=='roll')roll(room);
        else if(m.t=='finish'&&room.phase=='result')stopTo(room,'final');
        else if(m.t=='again'&&room.phase=='final'){room.round=0;room.dice=null;for(const p of room.players.values()){p.pts=START;p.bets={};p.delta=null;p.rescued=false}stopTo(room,'lobby')}
        else if(m.t=='secs'&&int(m.v,5,120)){room.secs=m.v;toHost(room)}
        else if(m.t=='kick'){for(const p of room.players.values())if(p.n===m.n){room.players.delete(p.id);p.conn?.send({t:'kicked'});p.conn=null}toHost(room);send(snap(room))}
      }
    };
    return conn;
  }
  function sweep(){for(const[k,r]of rooms)if(Date.now()-r.used>IDLE_MS){clearTimeout(r.timer);clearTimeout(r.flush);rooms.delete(k)}}
  return{connect,sweep,rooms};
}
const api={makeHub,KEYS,START,ROLL_MS};
if(typeof module!='undefined'&&module.exports)module.exports=api;else root.BauCua=api;
})(globalThis);
