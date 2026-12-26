const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const fs = require("fs");
const QRCode = require("qrcode");
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const rooms = new Map();
const CARS = new Set(["porsche-911","mercedes-s-class","mercedes-g-class","mercedes-vito","zaz-968","luaz-969m","police-prius","bogdan-atb","dump-truck","motorcycle","scooter","bicycle-ukraina","tractor","ambulance","rally-car","jeep-wrangler","porsche-cayman","bus"]);

function roomFor(id) {
  if (!rooms.has(id)) rooms.set(id, { players: new Map(), mode: "team", running: false, startedAt: 0, leaderboard: [], soloRuns: new Map(), countdownTimer: null, countdownStartAt:0, phase:"idle", teamParticipants:new Set(), teamFinishers:[], soloFinishers:new Map(), departed:new Map(), stateTimer:null, phaseKey:"" });
  return rooms.get(id);
}
function raceResults(r){
  if(r.mode==="solo")return [...r.soloFinishers.values()].sort((a,b)=>a.timeMs-b.timeMs||a.date-b.date);
  if(r.phase!=="finished"&&r.phase!=="paused")return [];
  const finished=new Set(r.teamFinishers.map(p=>p.id));
  const remaining=[...r.teamParticipants].filter(id=>!finished.has(id)).map(id=>r.players.get(id)||r.departed.get(id)).filter(Boolean).sort((a,b)=>b.progress-a.progress);
  return [...r.teamFinishers,...remaining.map(p=>({id:p.id,name:p.name,car:p.car,progress:p.progress,unfinished:true}))];
}
function snapshot(id) {
  const r = roomFor(id);
  return { room: id, mode: r.mode, running: r.running,
    players: [...r.players.values()].map(p => ({ id:p.id, name:p.name, color:p.color, car:p.car||"porsche-911", volume:p.volume||0, progress:p.progress||0, finished:p.finished||false, finishPlace:p.finishPlace||null })),
    leaderboard: r.leaderboard.filter(x=>x.mode===r.mode).slice(0,10), soloRuns: [...r.soloRuns.values()], phase:r.phase, results:(r.mode==="solo"&&r.soloRuns.size>0)?[]:raceResults(r), countdown:r.phase==="countdown"?{startAt:r.countdownStartAt,remainingMs:Math.max(0,r.countdownStartAt-Date.now())}:null, podium:r.mode==="solo" ? (r.soloRuns.size===0 ? [...r.soloFinishers.values()].sort((a,b)=>a.timeMs-b.timeMs||a.date-b.date).slice(0,3) : []) : ((r.phase==="finished"||r.phase==="paused"||r.teamFinishers.length>=3) ? r.teamFinishers.slice(0,3) : []) };
}
function saveRecord(r,mode,name,timeMs) {
  const record={mode,name,timeMs:Math.max(1,Math.round(timeMs)),date:Date.now()};
  r.leaderboard.push(record);
  r.leaderboard=["team","solo"].flatMap(m=>r.leaderboard.filter(x=>x.mode===m).sort((a,b)=>a.timeMs-b.timeMs||a.date-b.date).slice(0,30));
}
function cleanName(name){return String(name??"").trim().slice(0,18)||"Гравець";}
function maybeEndTeam(r){
  if(r.mode==="team"&&r.running&&[...r.teamParticipants].every(id=>!r.players.has(id)||r.players.get(id).finished)){
    r.running=false;r.phase="finished";
  }
}
function finishTeam(r,p) {
  if(p.progress<100||p.finished||!r.running||!r.startedAt||!r.teamParticipants.has(p.id)) return;
  p.finished=true;p.volume=0;p.finishPlace=r.teamFinishers.length+1;
  const timeMs=Math.max(1,Date.now()-r.startedAt);
  r.teamFinishers.push({id:p.id,name:p.name,car:p.car,timeMs,place:p.finishPlace,date:Date.now()});
  saveRecord(r,"team",p.name,timeMs);maybeEndTeam(r);
}
function clearCurrentRace(r){
  r.running=false;r.startedAt=0;r.countdownStartAt=0;r.phase="idle";r.teamParticipants.clear();r.teamFinishers=[];r.departed.clear();r.soloRuns.clear();r.soloFinishers.clear();
  r.players.forEach(p=>{p.progress=0;p.volume=0;p.finished=false;p.finishPlace=null;p.bonusApplied=false;});
}
// Players need race phase, not the other 99 players' positions.
const FRAME_MS=100;
function playerSnapshot(id){
  const r=roomFor(id);
  return {room:id,mode:r.mode,running:r.running,phase:r.phase,countdown:r.phase==="countdown"?{startAt:r.countdownStartAt,remainingMs:Math.max(0,r.countdownStartAt-Date.now())}:null,players:[],leaderboard:[],soloRuns:[],podium:[]};
}
function flushHost(id,r){
  if(r.stateTimer!==null){clearTimeout(r.stateTimer);r.stateTimer=null;}
  io.to(id+":hosts").emit("state",snapshot(id));
}
function broadcast(id){
  const r=roomFor(id),key=[r.mode,r.phase,r.running,r.countdownStartAt].join("|");
  if(key!==r.phaseKey){
    r.phaseKey=key;
    io.to(id+":players").emit("state",playerSnapshot(id));
    flushHost(id,r);
    return;
  }
  if(r.stateTimer===null)r.stateTimer=setTimeout(()=>{r.stateTimer=null;flushHost(id,r);},FRAME_MS);
}

app.get("/cars/cars-sprite.webp", (_,res)=>{const data=[1,2,3,4].map(n=>fs.readFileSync(path.join(__dirname,"public/cars",`sprite-part-${n}.txt`),"utf8")).join("");res.type("image/webp").send(Buffer.from(data,"base64"));});
app.get("/qr.svg", async (req,res)=>{
  const room=String(req.query.room||"").toUpperCase().replace(/[^A-Z0-9-]/g,"").slice(0,12);
  if(!room)return res.status(400).send("Room required");
  try{
    const secure=req.secure||String(req.get("x-forwarded-proto")||"").split(",")[0].trim()==="https";
    const origin=(secure?"https":"http")+"://"+req.get("host");
    const joinUrl=new URL("/join",origin);
    joinUrl.searchParams.set("room",room);
    const svg=await QRCode.toString(joinUrl.href,{type:"svg",width:240,margin:4,errorCorrectionLevel:"M"});
    res.set("Cache-Control","private, max-age=86400").type("image/svg+xml").send(svg);
  }catch(e){res.status(500).send("QR unavailable");}
});
app.use(express.static(path.join(__dirname, "public")));
app.get("/healthz", (_,res)=>res.json({ok:true}));
app.get("*", (_,res)=>res.sendFile(path.join(__dirname,"public","index.html")));

io.on("connection", socket => {
  socket.on("join", ({room="RACE", name="Гравець", color="#38bdf8", car="🏎️", role="player"}={}) => {
    room = String(room).toUpperCase().replace(/[^A-Z0-9-]/g,"").slice(0,12) || "RACE";
    if(socket.data.room)return;role=role==="host"?"host":"player";socket.data.room=room; socket.data.role=role; socket.join(room);socket.join(room+(role==="host"?":hosts":":players"));
    const r=roomFor(room);
    if(role==="player") {
      const id=socket.id;
      r.players.set(id,{id,name:cleanName(name),color,car:CARS.has(car)?car:"porsche-911",volume:0,progress:0,finished:false,instagramBonus:false,bonusApplied:false});
      socket.emit("joined",{id,room});
    }
    socket.emit("state",role==="host"?snapshot(room):playerSnapshot(room)); broadcast(room);
  });
  socket.on("claim-instagram-bonus", () => { const r=roomFor(socket.data.room||"RACE"),p=r.players.get(socket.id); if(!p||p.instagramBonus)return; p.instagramBonus=true; if(r.running&&r.teamParticipants.has(p.id)&&!p.finished&&!p.bonusApplied){p.progress=Math.min(100,(p.progress||0)+1.5);p.bonusApplied=true;finishTeam(r,p);} broadcast(socket.data.room); });
  socket.on("customize", ({color,car,name}={}) => { const r=roomFor(socket.data.room||"RACE"),p=r.players.get(socket.id); if(!p)return;
    if(typeof name==="string"){p.name=cleanName(name);const run=r.soloRuns.get(socket.id);if(run)run.name=p.name;const teamResult=r.teamFinishers.find(x=>x.id===p.id);if(teamResult)teamResult.name=p.name;const soloResult=r.soloFinishers.get(p.id);if(soloResult)soloResult.name=p.name;}
    if(/^#[0-9a-fA-F]{6}$/.test(String(color||"")))p.color=color; if(CARS.has(car))p.car=car; broadcast(socket.data.room); });
  socket.on("volume", value => {
    const r=roomFor(socket.data.room||"RACE"), p=r.players.get(socket.id);
    if(!p || p.finished || !r.running || r.mode!=="team" || !r.teamParticipants.has(p.id)) return;
    p.volume=Math.max(0,Math.min(1,Number(value)||0));
    p.progress=Math.min(100,p.progress + p.volume*0.58);
    finishTeam(r,p);
    broadcast(socket.data.room);
  });
  socket.on("solo-start", ({name,car,color}) => {
    const r=roomFor(socket.data.room||"RACE");
    if(r.mode!=="solo"||!r.players.has(socket.id))return;const player=r.players.get(socket.id);player.name=cleanName(name||player.name);r.soloRuns.set(socket.id,{id:socket.id,name:player.name,color:/^#[0-9a-fA-F]{6}$/.test(String(color||""))?color:"#43d9ff",car:CARS.has(car)?car:"porsche-911",progress:0,elapsedMs:0,finished:false});
    broadcast(socket.data.room);
  });
  socket.on("solo-progress", ({name,progress,elapsedMs}) => {
    const r=roomFor(socket.data.room||"RACE");
    const run=r.soloRuns.get(socket.id);
    if(r.mode!=="solo"||!run) return;
    run.name=cleanName(name||run.name);
    run.progress=Math.max(0,Math.min(100,Number(progress)||0));
    run.elapsedMs=Math.max(0,Number(elapsedMs)||0);
    broadcast(socket.data.room);
  });
  socket.on("solo-result", ({name,timeMs}) => {
    const r=roomFor(socket.data.room||"RACE");
    const run=r.soloRuns.get(socket.id);
    if(r.mode!=="solo"||!run)return;
    r.soloRuns.delete(socket.id);
    const time=Math.round(Number(timeMs));
    if(Number.isFinite(time)&&time>0&&time<=30000){
      const result={id:socket.id,name:cleanName(name||run.name),car:run.car,timeMs:time,date:Date.now()};
      const previous=r.soloFinishers.get(socket.id);
      if(!previous||time<previous.timeMs)r.soloFinishers.set(socket.id,result);
      saveRecord(r,"solo",result.name,time);
    }
    broadcast(socket.data.room);
  });
  socket.on("solo-abort",()=>{const r=roomFor(socket.data.room||"RACE");if(r.soloRuns.delete(socket.id))broadcast(socket.data.room);});
  socket.on("host", ({action,mode}) => {
    if(socket.data.role!=="host") return;
    const id=socket.data.room||"RACE"; const r=roomFor(id);
    if(action==="start" && r.mode==="team" && r.phase!=="countdown"){
      if(r.countdownTimer)clearTimeout(r.countdownTimer);
      clearCurrentRace(r);r.phase="countdown";r.players.forEach(p=>{if(p.instagramBonus){p.progress=1.5;p.bonusApplied=true;}});
      const duration=3000;const startAt=Date.now()+duration;r.countdownStartAt=startAt;io.to(id).emit("countdown",{startAt,remainingMs:duration});
      r.countdownTimer=setTimeout(()=>{r.running=true;r.phase="running";r.startedAt=Date.now();r.teamParticipants=new Set(r.players.keys());r.players.forEach(p=>{if(p.instagramBonus&&!p.bonusApplied){p.progress=1.5;p.bonusApplied=true;}});r.countdownTimer=null;r.countdownStartAt=0;maybeEndTeam(r);broadcast(id);},duration);
    }
    if(action==="stop"){if(r.countdownTimer){clearTimeout(r.countdownTimer);r.countdownTimer=null;io.to(id).emit("countdown-cancel");}r.running=false;r.phase=r.teamFinishers.length?"finished":"paused";}
    if(action==="reset"){if(r.countdownTimer){clearTimeout(r.countdownTimer);r.countdownTimer=null;io.to(id).emit("countdown-cancel");}clearCurrentRace(r);}
    if(action==="mode"){if(r.countdownTimer){clearTimeout(r.countdownTimer);r.countdownTimer=null;io.to(id).emit("countdown-cancel");}r.mode=mode==="solo"?"solo":"team";clearCurrentRace(r);}
    broadcast(id);
  });
  socket.on("disconnect",()=>{const id=socket.data.room; if(!id)return; const r=roomFor(id);const p=r.players.get(socket.id);if(p&&r.teamParticipants.has(p.id)&&!p.finished)r.departed.set(p.id,{...p});r.players.delete(socket.id);r.soloRuns.delete(socket.id);maybeEndTeam(r);broadcast(id);});
});
const port=process.env.PORT||3000;
server.listen(port,"0.0.0.0",()=>console.log("Voice Race listening on "+port));
