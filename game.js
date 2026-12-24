// Rooms and rounds. No network code here: server.js connects it to WebSockets.
const{MEMBERS,FUN,KEYS,MAX,int,isId,isMember,isMoney,outcome,clean,nets}=require('./ledger.js');
const ROLL_MS=9500,GRACE_MS=400,MAX_ROOMS=50,IDLE_MS=3*3600e3;

function makeHub({randomInt,newId,ledger,tryCode}){
  const rooms=new Map(),conns=new Set();
  const isLive=id=>[...rooms.values()].some(r=>r.game.id==id&&r.phase!='final');
  const pushProfiles=()=>{for(const c of conns)if(c.name)c.send(ledger.profile(c.name,isLive))};

  function newRoom(pin,key,banker){return{pin,key,banker,game:null,phase:'lobby',secs:20,dice:null,end:0,timer:null,flush:null,host:null,players:new Map(),used:Date.now()}}
  function startGame(r,banker){
    clearTimeout(r.timer);r.banker=banker;r.game={k:'game',id:newId(),at:Date.now(),banker,rounds:[]};r.phase='lobby';r.dice=null;r.end=0;
    const b=r.players.get(banker);if(b){r.players.delete(banker);if(b.conn){b.conn.send({t:'out',code:'banker'});b.conn.leave()}}
    for(const p of r.players.values()){p.bets={};p.s=0;p.delta=null}
  }
  function create(key,banker){let pin;do pin=String(randomInt(1000,10000));while(rooms.has(pin));const r=newRoom(pin,key,banker);startGame(r,banker);rooms.set(pin,r);return r}
  const addPlayer=(r,name,dev)=>{const p={name,dev,bets:{},s:0,delta:null,conn:null};r.players.set(name,p);return p};

  // After a server restart the banker's browser hands the room back. The ledger's copy of the game wins if it is longer.
  function restore(s,key){
    if(!s||typeof s!='object'||!/^\d{4}$/.test(s.pin)||rooms.has(s.pin)||!Array.isArray(s.players))return null;
    let g=clean(s.game);if(!g||g.at<ledger.since)return null; // a table from before a fresh start stays closed
    const kept=ledger.get(g.id);
    if(kept?.void||(kept&&kept.banker!=g.banker))return null;
    if(kept&&kept.rounds.length>=g.rounds.length)g=clean(kept);else if(g.rounds.length)ledger.put(g);
    const r=newRoom(s.pin,key,g.banker);r.game=g;r.secs=int(s.secs,5,300)?s.secs:20;
    const last=g.rounds.at(-1);r.dice=last?last.dice:null;r.phase=!last?'lobby':s.phase=='final'?'final':'result';
    for(const p of s.players.slice(0,MEMBERS.length))if(isMember(p?.name)&&p.name!=r.banker&&isId(p.dev)){const q=addPlayer(r,p.name,p.dev),b=last?.bets[p.name];if(b){q.bets=b;q.delta=outcome(b,last.dice)}}
    rooms.set(r.pin,r);return r;
  }

  const spent=p=>Object.values(p.bets).reduce((a,b)=>a+b,0);
  const left=r=>r.end?Math.max(0,r.end-Date.now()):0;
  const shownDice=r=>r.phase=='result'||r.phase=='final'?r.dice:null;
  const roundNo=r=>r.game.rounds.length+(r.phase=='bet'||r.phase=='roll'?1:0);

  function hostView(r){
    const t=nets(r.game),names=MEMBERS.filter(n=>r.players.has(n)||n in t);
    return{t:'host',list:MEMBERS.filter(isMoney),fun:FUN,pin:r.pin,banker:r.banker,phase:r.phase,round:roundNo(r),secs:r.secs,left:left(r),dice:shownDice(r),saved:ledger.saved(r.game.id),cancelled:!!ledger.get(r.game.id)?.void,
      players:names.map(n=>{const p=r.players.get(n);return{name:n,fun:FUN.includes(n),here:!!p,on:!!p?.conn,bets:p?.bets||{},delta:r.phase=='result'?p?.delta??null:null,net:t[n]||0}})};
  }
  const meView=(r,p)=>({t:'me',pin:r.pin,banker:r.banker,phase:r.phase,round:roundNo(r),left:left(r),secs:r.secs,name:p.name,fun:FUN.includes(p.name),bets:p.bets,s:p.s,dice:shownDice(r),delta:p.delta,net:nets(r.game)[p.name]||0,of:r.players.size});
  const snap=r=>({t:'snap',data:{pin:r.pin,phase:r.phase,secs:r.secs,game:r.game,players:[...r.players.values()].map(p=>({name:p.name,dev:p.dev}))}});
  function toHost(r){if(!r.flush)r.flush=setTimeout(()=>{r.flush=null;r.host?.send(hostView(r))},150)}
  function toAll(r){clearTimeout(r.flush);r.flush=null;r.host?.send(hostView(r));r.host?.send(snap(r));for(const p of r.players.values())p.conn?.send(meView(r,p))}

  function open(r){
    if(!r.players.size)return;
    clearTimeout(r.timer);r.phase='bet';r.dice=null;for(const p of r.players.values()){p.bets={};p.s=0;p.delta=null}
    r.end=Date.now()+r.secs*1000;r.timer=setTimeout(()=>roll(r),r.secs*1000+GRACE_MS);toAll(r);
  }
  function roll(r){if(r.phase!='bet')return;clearTimeout(r.timer);r.phase='roll';r.end=Date.now()+ROLL_MS;r.timer=setTimeout(()=>settle(r),ROLL_MS);toAll(r)}
  function settle(r){
    r.phase='result';r.end=0;r.dice=[0,0,0].map(()=>KEYS[randomInt(0,6)]);const bets={};
    for(const p of r.players.values()){p.delta=spent(p)?outcome(p.bets,r.dice):null;if(spent(p))bets[p.name]={...p.bets}}
    r.game.rounds.push({dice:r.dice,bets});ledger.put(r.game);toAll(r);pushProfiles();
  }

  function connect(send,close,ip){
    const c={send,close,name:null,ok:false};let room=null,me=null,role=null;conns.add(c);
    c.leave=()=>{
      if(role=='host'&&room?.host==c)room.host=null;
      if(me&&me.conn==c){me.conn=null;toHost(room)}
      room=me=role=null;
    };
    c.gone=()=>{c.leave();conns.delete(c)};
    const err=code=>send({t:'err',code});
    function asHost(r){c.leave();if(r.host&&r.host!=c){r.host.send({t:'taken'});r.host.close?.()}room=r;role='host';r.host=c;r.used=Date.now();send(hostView(r));send(snap(r))}
    function join(m){
      const r=rooms.get(String(m.pin));if(!r)return err('nopin');if(!isId(m.id))return;
      if(c.name==r.banker)return err('banker');
      let p=r.players.get(c.name);
      if(p?.conn&&p.conn!=c&&p.dev!=m.id&&!m.force)return err('inuse');
      if(!p)p=addPlayer(r,c.name,m.id);
      c.leave();if(p.conn&&p.conn!=c){p.conn.send({t:'taken'});p.conn.close?.()}
      room=r;me=p;role='player';p.conn=c;p.dev=m.id;r.used=Date.now();send(meView(r,p));toHost(r);r.host?.send(snap(r));
    }
    c.recv=m=>{
      if(!m||typeof m!='object')return;
      if(room)room.used=Date.now();
      if(m.t=='ping')return send({t:'pong'});
      if(!c.ok){const a=tryCode(m.code,ip);if(a!==true)return err(a);c.ok=true}

      if(m.t=='hi'){ // a phone: who are you, and are you in a game?
        send({t:'members',list:MEMBERS.map(name=>({name,fun:FUN.includes(name)}))});
        if(!isMember(m.name))return;
        if(c.name&&c.name!=m.name)c.leave();
        c.name=m.name;send(ledger.profile(c.name,isLive));if(m.pin)join(m);return;
      }
      if(m.t=='host'){
        if(!isId(m.key))return;
        let r=rooms.get(String(m.pin));if(r&&r.key!=m.key)r=null;
        r=r||restore(m.snap,m.key);
        if(!r){if(!isMoney(m.banker))return send({t:'pick',list:MEMBERS.filter(isMoney),fun:FUN});if(rooms.size>=MAX_ROOMS)return err('busy');r=create(m.key,m.banker)}
        return asHost(r);
      }
      if(c.name){
        if(m.t=='join')return join(m);
        if(m.t=='quit'){const r=room;if(role=='player'&&['lobby','final'].includes(r.phase)){r.players.delete(me.name);me.conn=null;room=me=role=null;toHost(r)}else c.leave();return}
        if(m.t=='paid'){const e=ledger.pay(m.id,m.from,c.name,m.amount);if(e)err(e);return pushProfiles()}
        if(m.t=='undo'){const e=ledger.undo(m.id,c.name,isLive);if(e)err(e);refresh();return pushProfiles()}
      }
      if(role=='player'&&m.t=='bet'){
        const b={};let ok=room.phase=='bet'&&m.bets&&typeof m.bets=='object';
        if(ok)for(const k of KEYS){const v=m.bets[k];if(v===undefined||v===0)continue;if(!int(v,1,MAX)){ok=false;break}b[k]=v}
        if(ok){me.bets=b;toHost(room)}
        me.s=int(m.s,0,1e9)?m.s:me.s;return send(meView(room,me));
      }
      if(role=='host'&&room.host==c){
        const r=room;
        if(m.t=='open'&&['lobby','result'].includes(r.phase))open(r);
        else if(m.t=='roll')roll(r);
        else if(m.t=='finish'&&r.phase=='result'){r.phase='final';toAll(r);pushProfiles()}
        else if(m.t=='again'&&isMoney(m.banker)&&(r.phase=='final'||r.phase=='lobby')){startGame(r,m.banker);toAll(r);pushProfiles()}
        else if(m.t=='secs'&&int(m.v,5,300)){r.secs=m.v;toHost(r)}
        else if(m.t=='kick'&&r.phase=='lobby'){const p=r.players.get(m.name);if(p){r.players.delete(p.name);if(p.conn){p.conn.send({t:'out',code:'kicked'});p.conn.leave()}toHost(r);send(snap(r))}}
      }
    };
    return c;
  }
  const refresh=()=>{for(const r of rooms.values())toHost(r)}; // the host screen shows whether results are stored
  function sweep(){for(const[k,r]of rooms)if(Date.now()-r.used>IDLE_MS){clearTimeout(r.timer);clearTimeout(r.flush);rooms.delete(k)}}
  return{connect,sweep,refresh,rooms};
}
module.exports={makeHub};
