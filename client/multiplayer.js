(() => {
  'use strict';
  const cfg = window.HORIZON_MULTIPLAYER_CONFIG || {};
  const css = `#hrmp{position:fixed;inset:0;z-index:99999;background:rgba(8,5,20,.94);backdrop-filter:blur(14px);color:#fff;font:600 14px Inter,system-ui,sans-serif;display:none;align-items:center;justify-content:center;padding:18px;box-sizing:border-box}#hrmp *{box-sizing:border-box}#hrmp .panel{width:min(100%,460px);max-height:90dvh;overflow:auto;border:1px solid #ff6fa855;border-radius:20px;padding:18px;background:linear-gradient(145deg,#211438,#100b20);box-shadow:0 18px 60px #0009}#hrmp h2{margin:0 0 6px;font-size:22px}#hrmp p{color:#cfc1e4;line-height:1.45}#hrmp button,#hrmp input{font:inherit;border-radius:11px;padding:12px;border:1px solid #ffffff24}#hrmp button{background:#392552;color:#fff;width:100%;margin:5px 0;cursor:pointer}#hrmp button.primary{background:linear-gradient(90deg,#ff3d8f,#ff8a4c);border:0;font-weight:900}#hrmp input{width:100%;background:#100b20;color:#fff;margin:4px 0 8px}#hrmp .split{display:grid;grid-template-columns:1fr 1fr;gap:8px}#hrmp .muted{font-size:12px;color:#b5a7c9}#hrmp .players{display:grid;gap:7px;margin:12px 0}#hrmp .player{display:flex;align-items:center;gap:9px;padding:9px;border-radius:10px;background:#ffffff0b}#hrmp .orb{width:25px;height:25px;border-radius:50%;background:linear-gradient(135deg,#ff5ca8,#7c6bff);box-shadow:0 0 12px #ff5ca866}#hrmp .status{color:#7fffe0;font-size:12px}#hrmp .close{background:transparent;border-color:#ffffff30}#hrmp .error{color:#ff9cb8;min-height:18px;font-size:12px}#hrmp-hud{position:fixed;z-index:9998;top:max(10px,env(safe-area-inset-top));right:10px;width:min(210px,48vw);padding:8px;border:1px solid #ff6fa855;border-radius:12px;background:#100b20d9;color:#fff;font:600 11px Inter,system-ui,sans-serif;display:none;pointer-events:auto;max-height:42vh;overflow:auto}#hrmp-hud button{width:auto;margin:3px;padding:5px 8px;font:600 10px Inter,system-ui,sans-serif;background:#392552;color:#fff;border:1px solid #ffffff35;border-radius:7px}#hrmp-hud b{color:#ff9ac7}#hrmp-hud .line{display:flex;justify-content:space-between;gap:5px;margin:3px 0}#hrmp-hud .dead{opacity:.45;text-decoration:line-through}@media(max-width:380px){#hrmp .panel{padding:13px}#hrmp-hud{font-size:10px}}`;
  const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);
  const modal = document.createElement('div'); modal.id = 'hrmp';
  modal.innerHTML = `<div class="panel"><h2>HORIZON RUSH · MULTIPLAYER</h2><p>Race with up to 4 players. Choose a mode, then find a public race or create/join a private room.</p><div class="split"><button class="primary" data-act="public-survival">Infinite Survival</button><button class="primary" data-act="public-distance">Random Distance</button></div><p class="muted">Infinite Survival · last runner alive wins<br>Random Distance · shared 1,000–3,000 m finish</p><hr style="border-color:#ffffff18"><button data-act="create-survival">Create private · Survival</button><button data-act="create-distance">Create private · Distance</button><input id="hrmp-code" maxlength="6" placeholder="PRIVATE ROOM CODE" autocomplete="off"><button data-act="join">Join private room</button><div id="hrmp-room" hidden><p>Room <b id="hrmp-room-code"></b> · <span id="hrmp-room-mode"></span></p><p id="hrmp-room-info" class="muted"></p><div id="hrmp-players" class="players"></div><button class="primary" data-act="ready">Start race (room host)</button></div><div class="error" id="hrmp-error" role="status"></div><button class="close" data-act="close">Close</button></div>`;
  document.body.appendChild(modal);
  const hud = document.createElement('div'); hud.id='hrmp-hud'; document.body.appendChild(hud);
  let socket = null, room = null, mode = null, selfId = null, connected = false, raceActive = false, lastSend = 0, lastProgress = 0, eliminated = false, racePlayers = [];
  const playerFrames = new Map();
  let frameRoomId = null;
  const INTERPOLATION_MS = 50;
  let spectateTargetId = null;
  function rememberPlayers(players) {
    const receivedAt = performance.now();
    for (const player of players || []) {
      const frames = playerFrames.get(player.id) || [];
      const sequence = Number(player.sequence) || 0;
      if (frames.length && sequence <= (Number(frames[frames.length - 1].sequence) || 0)) continue;
      frames.push({ ...player, receivedAt });
      if (frames.length > 12) frames.shift();
      playerFrames.set(player.id, frames);
    }
  }
  function interpolatedPlayers() {
    const renderAt = performance.now() - INTERPOLATION_MS;
    return racePlayers.map(player => {
      const frames = playerFrames.get(player.id);
      if (!frames?.length) return player;
      if (frames.length === 1) return frames[0];
      let a = frames[0], b = frames[frames.length - 1];
      for (let i = 1; i < frames.length; i++) {
        if (frames[i].receivedAt >= renderAt) { a = frames[i - 1]; b = frames[i]; break; }
      }
      const span = Math.max(1, b.receivedAt - a.receivedAt);
      const t = Math.max(0, Math.min(1, (renderAt - a.receivedAt) / span));
      const mix = key => Number(a[key] || 0) + (Number(b[key] || 0) - Number(a[key] || 0)) * t;
      return { ...player, worldX: mix('worldX'), progress: mix('progress'), worldY: mix('worldY'), offset: mix('offset'), rotation: mix('rotation') };
    });
  }
  const $ = id => document.getElementById(id);
  const say = msg => { $('hrmp-error').textContent = msg || ''; };
  const open = () => { modal.style.display='flex'; say(''); };
  const close = () => { modal.style.display='none'; };
  function renderRoom(r) {
    if (frameRoomId !== r.id) { playerFrames.clear(); frameRoomId = r.id; }
    room = r; racePlayers = r.players || []; rememberPlayers(racePlayers); $('hrmp-room').hidden = false; $('hrmp-room-code').textContent = r.id; $('hrmp-room-mode').textContent = r.mode === 'survival' ? 'Infinite Survival' : `Random Distance · ${r.targetDistance} m`;
    $('hrmp-room-info').textContent = `${r.players.length}/4 players · ${r.status}`;
    const startButton = modal.querySelector('[data-act="ready"]');
    if (startButton) startButton.hidden = !!r.hostId && r.hostId !== selfId;
    $('hrmp-players').innerHTML = r.players.map(p => `<div class="player"><span class="orb"></span><span>${escapeHtml(p.name)}${p.id === r.hostId ? ' · HOST' : ''}</span><span style="margin-left:auto" class="status">${p.finishedAt ? 'FINISHED' : p.alive ? Math.floor(p.progress)+' m' : 'OUT'}</span></div>`).join('');
  }
  const escapeHtml = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  async function connect() {
    if(socket?.readyState===WebSocket.OPEN) return;
    if(!cfg.serverUrl || cfg.serverUrl.includes('YOUR-RENDER')) throw new Error('Set your Render WebSocket URL in client/config.js first.');
    await new Promise((resolve,reject)=>{
      const guestName='Runner '+Math.floor(1000+Math.random()*9000);
       socket=new WebSocket(cfg.serverUrl+'?name='+encodeURIComponent(guestName)); let settled=false;
      const timeout=setTimeout(()=>{if(!settled){settled=true;reject(new Error('Multiplayer server timed out.'));socket?.close();}},12000);
      socket.onopen=()=>{connected=true; if(!settled){settled=true;clearTimeout(timeout);resolve();}};
      socket.onerror=()=>{if(!settled){settled=true;clearTimeout(timeout);reject(new Error('Could not connect to the multiplayer server.'));}};
      socket.onclose=e=>{connected=false;raceActive=false;hud.style.display='none';if(!settled){settled=true;clearTimeout(timeout);reject(new Error(e.reason||'Connection closed.'));}};
      socket.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch{return} handle(m)};
    });
  }
  function send(type,data={}) { if(socket?.readyState!==WebSocket.OPEN) throw new Error('Not connected. Reopen multiplayer and reconnect.'); socket.send(JSON.stringify({type,...data})); }
  function handle(m) {
    if(m.type==='connected'){selfId=m.user?.id||null;if(room)renderRoom(room);return;}
    if(m.type==='error'){say(m.message);return;}
    if(m.type==='room:joined'){renderRoom(m.room);say('Room ready. Invite friends with the code above.');}
    if(m.type==='room:update'){renderRoom(m.room);}
    if(m.type==='race:countdown'){say(`Race starts in ${m.seconds}…`);}
    if(m.type==='race:start'){mode=m.mode;room=room||{};room.status='racing';room.seed=m.seed;room.targetDistance=m.targetDistance;raceActive=true;eliminated=false;spectateTargetId=null;lastProgress=0;lastSend=0;playerFrames.clear();if(m.players){racePlayers=m.players;rememberPlayers(m.players);}close();hud.style.display='block'; if(window.HORIZON_START_MULTIPLAYER) window.HORIZON_START_MULTIPLAYER(m);}
    if(m.type==='race:state'){drawHud(m.players,m.winnerId); if(m.winnerId) showResult(m.winnerId,m.players);}
    if(m.type==='player:eliminated'){drawHud(m.players); if(m.playerId===selfId){eliminated=true; selectSpectator();}}
    if(m.type==='race:finished'){raceActive=false;if(room)room.status='finished';drawHud(m.players,m.winnerId);showResult(m.winnerId,m.players);}
  }
  function drawHud(players,winnerId){
    racePlayers = players || [];
    rememberPlayers(racePlayers);
    const sorted=[...players].sort((a,b)=>(b.alive-a.alive)||b.progress-a.progress);
    const runners = sorted.filter(p => p.alive && p.id !== selfId);
    const spectator = eliminated && runners.length;
    if (spectator && !runners.some(p => p.id === spectateTargetId)) spectateTargetId = runners[0].id;
    hud.innerHTML=`<div><b>${mode==='survival'?'INFINITE SURVIVAL':'DISTANCE RACE'}</b></div>`+sorted.map((p,i)=>`<div class="line ${p.alive?'':'dead'}"><span>${i+1}. ${escapeHtml(p.name)}</span><span>${p.finishedAt?'FINISHED':p.alive?Math.floor(p.progress)+'m':'OUT'}</span></div>`).join('')+
      (spectator ? '<div class="status">SPECTATING · choose a living runner</div><div class="spectate-list">'+runners.map(p=>`<button type="button" data-spectate="${escapeHtml(p.id)}" aria-pressed="${p.id===spectateTargetId}">${p.id===spectateTargetId?'● ':''}${escapeHtml(p.name)} · ${Math.floor(p.progress)} m</button>`).join('')+'</div>' : '')+
      (eliminated && !runners.length ? '<div class="status">No living runners to spectate</div>' : '')+
      (winnerId?'<div class="status">Race complete</div>':'');
  }
  function selectSpectator(id) {
    const alive = racePlayers.filter(p => p.alive && p.id !== selfId);
    if (!alive.length) { spectateTargetId = null; return; }
    spectateTargetId = alive.some(p => p.id === id) ? id : alive[0].id;
    const chosen = alive.find(p => p.id === spectateTargetId);
    if (chosen) hud.dataset.spectating = chosen.name;
  }
  hud.addEventListener('click', e => {
    const button = e.target.closest('[data-spectate]');
    if (button) { selectSpectator(button.dataset.spectate); drawHud(racePlayers); }
  });
  function showResult(winnerId,players){
    const winner=players.find(p=>p.id===winnerId); open(); $('hrmp-room').hidden=false;
    $('hrmp-room-info').innerHTML=`<b>${winner?escapeHtml(winner.name)+' wins!':'No winner this round.'}</b><br>Race complete. Return to lobby to play again.`;
    $('hrmp-players').innerHTML=[...players].sort((a,b)=>b.progress-a.progress).map(p=>`<div class="player"><span class="orb"></span>${escapeHtml(p.name)} <span style="margin-left:auto">${p.finishedAt?(p.id===winnerId?'Winner':'Finished'):(p.alive?'Survived':'Eliminated')}</span></div>`).join('');
    const startButton=modal.querySelector('[data-act="ready"]');
    if(startButton){startButton.hidden=!!room?.hostId&&room.hostId!==selfId;startButton.textContent='Start another race';}
    say('');
  }
  async function act(a){
    try {
      if(a==='close'){close();return;}
      if(a==='join'){await connect();mode=null;send('room:join',{code:$('hrmp-code').value.trim().toUpperCase()});return;}
      if(a==='ready'){send('race:ready');return;}
      const [kind,gameMode]=a.split('-'); mode=gameMode;
      await connect(); if(kind==='public') send('queue:join',{mode}); else send('room:create',{mode});
    } catch(e){say(e.message||'Something went wrong.');}
  }
  modal.addEventListener('click',e=>{const b=e.target.closest('[data-act]');if(b)act(b.dataset.act);});
  function tick(progress,player,motion={}){
    if(!raceActive||eliminated||!connected)return;
    const now=performance.now(); if(now-lastSend<33)return; lastSend=now;
    const n=Math.max(lastProgress,Number(progress)||0);lastProgress=n;
    let state='run';
    if(player?.slide>0)state='slide';
    else if(player?.flip>0)state='flip';
    else if(player?.dash>0)state='dash';
    else if(player&&!player.ground)state=Number(player.vy)<0?'jump':'fall';
    const packet={progress:n,state,worldX:Number(motion.worldX)||0,worldY:Number(motion.worldY)||0,offset:Number(motion.offset)||40,rotation:Number(motion.rotation)||0,skin:Number(motion.skin)||0,effect:Number(motion.effect)||0};
    try{send('race:update',packet);}catch{}
    // The server decides the finish from its accepted world position; keep sending until it confirms.
  }
  function eliminate(reason='fell'){if(!raceActive||eliminated)return;eliminated=true;try{send('race:eliminate',{reason});}catch{};selectSpectator();say('You are eliminated. Choose a living runner to spectate.');}
  window.HRMP={open,close,tick,eliminate,get active(){return raceActive},get mode(){return mode},get room(){return room},get players(){return interpolatedPlayers()},get selfId(){return selfId},get spectatingPlayer(){return eliminated ? interpolatedPlayers().find(p=>p.id===spectateTargetId&&p.alive)||null : null},get eliminated(){return eliminated}};
})();
