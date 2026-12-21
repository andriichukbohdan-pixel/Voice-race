const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const fs = require("fs");
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const rooms = new Map();
const CARS = new Set(["porsche-911","mercedes-s-class","mercedes-g-class","mercedes-vito","zaz-968","luaz-969m","police-prius","bogdan-atb","dump-truck","motorcycle","scooter","bicycle-ukraina","tractor","ambulance","rally-car","jeep-wrangler","porsche-cayman","bus"]);

function roomFor(id) {
  if (!rooms.has(id)) rooms.set(id, { players: new Map(), mode: "team", running: false, startedAt: 0, leaderboard: [], soloRuns: new Map(), countdownTimer: null });
  return rooms.get(id);
}
function snapshot(id) {
  const r = roomFor(id);
  return { room: id, mode: r.mode, running: r.running,
    players: [...r.players.values()].map(p => ({ id:p.id, name:p.name, color:p.color, car:p.car||"porsche-911", volume:p.volume||0, progress:p.progress||0, finished:p.finished||false })),
    leaderboard: r.leaderboard.filter(x=>x.mode===r.mode).slice(0,10), soloRuns: [...r.soloRuns.values()] };
}
function saveRecord(r,mode,name,timeMs) {
  const record={mode,name,timeMs:Math.max(1,Math.round(timeMs)),date:Date.now()};
  r.leaderboard.push(record);
  r.leaderboard=["team","solo"].flatMap(m=>r.leaderboard.filter(x=>x.mode===m).sort((a,b)=>a.timeMs-b.timeMs||a.date-b.date).slice(0,30));
}
function finishTeam(r,p) {
  if(p.progress<100||p.finished||!r.running||!r.startedAt) return;
  p.finished=true;
  saveRecord(r,"team",p.name,Date.now()-r.startedAt);
}
function broadcast(id) { io.to(id).emit("state", snapshot(id)); }

app.get("/cars/cars-sprite.webp", (_,res)=>{const data=[1,2,3,4].map(n=>fs.readFileSync(path.join(__dirname,"public/cars",`sprite-part-${n}.txt`),"utf8")).join("");res.type("image/webp").send(Buffer.from(data,"base64"));});
app.use(express.static(path.join(__dirname, "public")));
app.get("/healthz", (_,res)=>res.json({ok:true}));
app.get("*", (_,res)=>res.sendFile(path.join(__dirname,"public","index.html")));

io.on("connection", socket => {
  socket.on("join", ({room="RACE", name="Гравець", color="#38bdf8", car="🏎️", role="player"}={}) => {
    room = String(room).toUpperCase().replace(/[^A-Z0-9-]/g,"").slice(0,12) || "RACE";
    socket.data.room=room; socket.data.role=role; socket.join(room);
    const r=roomFor(room);
    if(role==="player") {
      const id=socket.id;
      r.players.set(id,{id,name:String(name).slice(0,18),color,car:CARS.has(car)?car:"porsche-911",volume:0,progress:0,finished:false,instagramBonus:false,bonusApplied:false});
      socket.emit("joined",{id,room});
    }
    socket.emit("state",snapshot(room)); broadcast(room);
  });
  socket.on("claim-instagram-bonus", () => { const r=roomFor(socket.data.room||"RACE"),p=r.players.get(socket.id); if(!p||p.instagramBonus)return; p.instagramBonus=true; if(r.running&&!p.bonusApplied){p.progress=Math.min(100,(p.progress||0)+1.5);p.bonusApplied=true;finishTeam(r,p);} broadcast(socket.data.room); });
  socket.on("customize", ({color,car}={}) => { const r=roomFor(socket.data.room||"RACE"),p=r.players.get(socket.id); if(!p)return; if(/^#[0-9a-fA-F]{6}$/.test(String(color||"")))p.color=color; if(CARS.has(car))p.car=car; broadcast(socket.data.room); });
  socket.on("volume", value => {
    const r=roomFor(socket.data.room||"RACE"), p=r.players.get(socket.id);
    if(!p || p.finished || !r.running || r.mode!=="team") return;
    p.volume=Math.max(0,Math.min(1,Number(value)||0));
    p.progress=Math.min(100,p.progress + p.volume*0.58);
    finishTeam(r,p);
    broadcast(socket.data.room);
  });
  socket.on("solo-start", ({name,car,color}) => {
    const r=roomFor(socket.data.room||"RACE");
    if(r.mode!=="solo")return;r.soloRuns.set(socket.id,{id:socket.id,name:String(name||"Гравець").slice(0,18),color:/^#[0-9a-fA-F]{6}$/.test(String(color||""))?color:"#43d9ff",car:CARS.has(car)?car:"porsche-911",progress:0,elapsedMs:0,finished:false});
    broadcast(socket.data.room);
  });
  socket.on("solo-progress", ({name,progress,elapsedMs}) => {
    const r=roomFor(socket.data.room||"RACE");
    const run=r.soloRuns.get(socket.id);
    if(r.mode!=="solo"||!run) return;
    run.name=String(name||run.name).slice(0,18);
    run.progress=Math.max(0,Math.min(100,Number(progress)||0));
    run.elapsedMs=Math.max(0,Number(elapsedMs)||0);
    broadcast(socket.data.room);
  });
  socket.on("solo-result", ({name,timeMs}) => {
    const r=roomFor(socket.data.room||"RACE");
    r.soloRuns.delete(socket.id);
    const time=Math.max(1,Math.round(Number(timeMs)||0));
    if(time<=30000){saveRecord(r,"solo",String(name||"Гравець").slice(0,18),time);}
    broadcast(socket.data.room);
  });
  socket.on("host", ({action,mode}) => {
    if(socket.data.role!=="host") return;
    const id=socket.data.room||"RACE"; const r=roomFor(id);
    if(action==="start" && r.mode==="team"){
      if(r.countdownTimer)clearTimeout(r.countdownTimer);
      r.running=false;r.players.forEach(p=>{p.progress=0;p.volume=0;p.finished=false;p.bonusApplied=false;if(p.instagramBonus){p.progress=1.5;p.bonusApplied=true;}});
      const startAt=Date.now()+4000;io.to(id).emit("countdown",{startAt});broadcast(id);
      r.countdownTimer=setTimeout(()=>{r.running=true;r.startedAt=Date.now();r.countdownTimer=null;broadcast(id);},4000);
    }
    if(action==="stop"){if(r.countdownTimer){clearTimeout(r.countdownTimer);r.countdownTimer=null;io.to(id).emit("countdown-cancel");}r.running=false;}
    if(action==="reset"){if(r.countdownTimer){clearTimeout(r.countdownTimer);r.countdownTimer=null;io.to(id).emit("countdown-cancel");}r.running=false;r.players.clear();r.soloRuns.clear();}
    if(action==="mode"){if(r.countdownTimer){clearTimeout(r.countdownTimer);r.countdownTimer=null;io.to(id).emit("countdown-cancel");}r.mode=mode==="solo"?"solo":"team";r.running=false;r.soloRuns.clear();r.players.forEach(p=>{p.progress=0;p.volume=0;p.finished=false;});}
    broadcast(id);
  });
  socket.on("disconnect",()=>{const id=socket.data.room; if(!id)return; const r=roomFor(id);r.players.delete(socket.id);r.soloRuns.delete(socket.id);broadcast(id);});
});
const port=process.env.PORT||3000;
server.listen(port,"0.0.0.0",()=>console.log("Voice Race listening on "+port));
