// Who owes whom. Every game and every payment is kept as one item, and debts are always
// added up from those items, so there is no running total that could drift.
// The names live in the server's settings, not in this public code.
const names=v=>(v||'').split(',').map(s=>s.trim()).filter(Boolean);
const MEMBERS=names(process.env.MEMBERS);
const FUN=names(process.env.FUN); // they play along, but never count for money and are never the banker
if(MEMBERS.length<2||FUN.some(n=>!MEMBERS.includes(n)))throw new Error('Set MEMBERS, and FUN with names from that list');
const KEYS=['deer','gourd','rooster','fish','crab','shrimp'];
const MAX=1e9; // only stops typing accidents that no computer number could hold
const int=(v,a,b)=>Number.isInteger(v)&&v>=a&&v<=b;
const isId=s=>typeof s=='string'&&/^[\w-]{8,64}$/.test(s);
const isMember=n=>MEMBERS.includes(n),isMoney=n=>isMember(n)&&!FUN.includes(n);

// What a set of bets wins or loses: each die that shows the picture pays the bet once, no match loses it.
function outcome(bets,dice){let d=0;for(const k in bets){const hits=dice.filter(x=>x==k).length;d+=hits?bets[k]*hits:-bets[k]}return d}

// Returns a safe copy of a stored item, or null. Results are worked out again from bets and dice.
function clean(x){
  if(!x||typeof x!='object'||!isId(x.id)||!int(x.at,1,1e14))return null;
  if(x.k=='pay')return isMoney(x.from)&&isMoney(x.to)&&x.from!=x.to&&int(x.amount,1,1e13)?{k:'pay',id:x.id,at:x.at,from:x.from,to:x.to,amount:x.amount,void:!!x.void}:null;
  if(x.k!='game'||!isMoney(x.banker)||!Array.isArray(x.rounds)||x.rounds.length>5000)return null;
  const rounds=[];
  for(const r of x.rounds){
    if(!r||!Array.isArray(r.dice)||r.dice.length!=3||!r.dice.every(d=>KEYS.includes(d))||typeof r.bets!='object'||!r.bets)return null;
    const bets={};
    for(const n in r.bets){if(!isMember(n)||n==x.banker)return null;const b={};for(const k of KEYS){const v=r.bets[n]?.[k];if(v===undefined)continue;if(!int(v,1,MAX))return null;b[k]=v}bets[n]=b}
    rounds.push({dice:[...r.dice],bets});
  }
  return{k:'game',id:x.id,at:x.at,banker:x.banker,rounds,void:!!x.void};
}
// Each player's result over a whole game. Above zero: the banker owes the player.
function nets(game){const t={};for(const r of game.rounds)for(const n in r.bets)t[n]=(t[n]||0)+outcome(r.bets[n],r.dice);return t}

// since: a fresh start. Older items stay in storage but no longer count.
function makeLedger({since=0,items=[],save=async()=>{},onSaved=()=>{}}={}){
  const all=new Map(),pending=new Map(),sums=new WeakMap();let busy=false,fast=false,wake=null,aside=0;
  const wait=ms=>new Promise(r=>{const t=setTimeout(r,fast?300:ms);wake=()=>{clearTimeout(t);r()}});
  const netsOf=x=>{if(!sums.has(x))sums.set(x,nets(x));return sums.get(x)}; // stored items never change, only get replaced
  for(const x of items){const c=clean(x);if(!c)continue;if(c.at<since)aside++;else all.set(c.id,c)}
  function put(item){const c=clean(item);if(!c)throw new Error('bad ledger item');all.set(c.id,c);pending.set(c.id,c);flush();return c}
  async function flush(){ // keeps trying until the item is stored
    if(busy)return;busy=true;let tries=0;
    while(pending.size){
      const[id,x]=pending.entries().next().value;
      try{await save(x);if(pending.get(id)===x)pending.delete(id);tries=0;if(!pending.size)onSaved()}
      catch(e){tries++;console.error('ledger save failed, trying again:',e.message);onSaved();await wait(Math.min(8000,500*2**Math.min(tries,4)))}
    }
    busy=false;
  }
  // how much a owes b after everything is set off against each other; below zero means b owes a
  function debt(a,b){
    let t=0;
    for(const x of all.values()){
      if(x.void)continue;
      if(x.k=='pay'){if(x.from==a&&x.to==b)t-=x.amount;else if(x.from==b&&x.to==a)t+=x.amount}
      else if(x.banker==a){t+=netsOf(x)[b]||0}else if(x.banker==b)t-=netsOf(x)[a]||0;
    }
    return t;
  }
  function profile(me,isLive=()=>false){
    const owe=[],get=[],log=[];
    if(isMoney(me)){
      for(const o of MEMBERS)if(o!=me&&isMoney(o)){const d=debt(me,o);if(d>0)owe.push({name:o,amount:d});else if(d<0)get.push({name:o,amount:-d})}
      for(const x of all.values()){
        if(x.k=='pay'&&(x.from==me||x.to==me))log.push({k:'pay',id:x.id,at:x.at,from:x.from,to:x.to,amount:x.amount,void:x.void,undo:x.to==me&&!x.void});
        if(x.k=='game'){const t=netsOf(x);let net=t[me];if(x.banker==me)net=-Object.keys(t).filter(isMoney).reduce((s,n)=>s+t[n],0);
          if(net!==undefined&&(x.banker!=me||x.rounds.length))log.push({k:'game',id:x.id,at:x.at,banker:x.banker,rounds:x.rounds.length,net,void:x.void,live:isLive(x.id),undo:x.banker==me&&!x.void&&!isLive(x.id)})}
      }
      log.sort((a,b)=>b.at-a.at);
    }
    owe.sort((a,b)=>b.amount-a.amount);get.sort((a,b)=>b.amount-a.amount);
    return{t:'profile',name:me,fun:FUN.includes(me),owe,get,log:log.slice(0,40)};
  }
  function pay(id,from,to,amount){ // only called for the person who received the money
    if(!isId(id)||!isMoney(from)||!isMoney(to)||from==to||!int(amount,1,1e13))return'bad';
    if(all.has(id))return null; // the same tap sent twice
    if(amount>debt(from,to))return'toomuch';
    put({k:'pay',id,at:Date.now(),from,to,amount});return null;
  }
  function undo(id,me,isLive=()=>false){
    const x=all.get(id);if(!x||x.void||(x.k=='pay'?x.to:x.banker)!=me||isLive(id))return'bad';
    put({...x,void:true});return null;
  }
  const hurry=()=>{fast=true;wake?.()}; // the server is about to stop
  return{since,aside,put,hurry,debt,profile,pay,undo,get:id=>all.get(id),saved:id=>!pending.has(id),get size(){return all.size},get waiting(){return pending.size}};
}
module.exports={MEMBERS,FUN,KEYS,MAX,int,isId,isMember,isMoney,outcome,clean,nets,makeLedger};
