'use strict';
require('dotenv').config();
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { randomUUID } = require('node:crypto');
const { RoomManager } = require('./rooms');
const PORT = Number(process.env.PORT || 10000);
// Fail closed to the production website and this service when no explicit
// deployment allowlist is supplied. Native clients without an Origin remain supported.
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'https://k210209-studios.online,https://www.k210209-studios.online,https://horizon-rush-v2.onrender.com')
  .split(',').map(s => s.trim()).filter(Boolean);
const manager = new RoomManager({ maxPlayers: Math.min(4, Math.max(2, Number(process.env.MAX_PLAYERS_PER_ROOM || 4))), emptyTtlMs: Number(process.env.ROOM_EMPTY_TTL_MS || 60000) });
const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.includes(origin)) { res.writeHead(403); return res.end('Origin not allowed'); }
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.method === 'GET' && req.url && req.url.startsWith('/client/')) {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
    catch { res.writeHead(400); return res.end('Bad request'); }
    const root = path.resolve(__dirname, '..', 'client');
    const file = path.resolve(root, '.' + pathname.slice('/client'.length));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.mp3':'audio/mpeg', '.woff2':'font/woff2' };
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'content-type':'text/plain; charset=utf-8' }); return res.end(err.code === 'ENOENT' ? 'Not found' : 'Server error'); }
      res.writeHead(200, { 'content-type':types[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control':'no-cache', 'x-content-type-options':'nosniff' });
      res.end(data);
    });
    return;
  }
  if (req.url === '/' || req.url === '/index.html') { res.writeHead(200, { 'content-type':'application/json','cache-control':'no-store' }); return res.end(JSON.stringify({ ok:true, service:'horizon-rush-multiplayer', health:'/health', websocket:'/ws', playersPerRoom:4, modes:['survival','distance'] })); }
  if (req.url === '/health') { res.writeHead(200, { 'content-type':'application/json','cache-control':'no-store' }); return res.end(JSON.stringify({ ok:true, service:'horizon-rush-multiplayer', playersPerRoom:4, modes:['survival','distance'] })); }
  res.writeHead(404, { 'content-type':'application/json' }); res.end(JSON.stringify({ error:'Not found' }));
});
const wss = new WebSocketServer({ noServer:true, maxPayload: 16 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.length && !allowedOrigins.includes(origin)) return socket.destroy();
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, url));
});
wss.on('connection', (ws, req, url) => {
  const requestedName = String(url.searchParams.get('name') || 'Runner').replace(/[<>\u0000-\u001f]/g, '').trim();
  const user = { id: randomUUID(), name: (requestedName || 'Runner').slice(0, 20), socket: ws };
  ws.user = user; ws.isAlive = true;
  ws.send(JSON.stringify({ type:'connected', user:{ id:user.id, name:user.name } }));
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return ws.send(JSON.stringify({type:'error',message:'Invalid message'})); }
    try {
      let room;
      switch (msg.type) {
        case 'queue:join': room = manager.joinPublic(ws.user, msg.mode); ws.send(JSON.stringify({type:'room:joined',room})); break;
        case 'room:create': room = manager.create(ws.user, msg.mode, true); ws.send(JSON.stringify({type:'room:joined',room})); break;
        case 'room:join': room = manager.joinPrivate(ws.user, msg.code); ws.send(JSON.stringify({type:'room:joined',room})); break;
        case 'race:ready': room = manager.start(ws.user.id); ws.send(JSON.stringify({type:'race:ready',room})); break;
        case 'race:update': manager.update(ws.user.id, msg); break;
        case 'race:eliminate': manager.eliminate(ws.user.id, String(msg.reason || 'eliminated').slice(0,40)); break;
        case 'room:leave': manager.leave(ws.user.id); ws.send(JSON.stringify({type:'room:left'})); break;
        case 'ping': ws.send(JSON.stringify({type:'pong',at:Date.now()})); break;
        default: ws.send(JSON.stringify({type:'error',message:'Unsupported message type'}));
      }
    } catch (e) { ws.send(JSON.stringify({type:'error',message:e.message || 'Request failed'})); }
  });
  ws.on('close', () => manager.leave(ws.user.id));
  ws.on('error', () => manager.leave(ws.user.id));
});
const heartbeat = setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 25000);
const stateBroadcast = setInterval(() => manager.broadcastStates(), 33);
server.listen(PORT, '0.0.0.0', () => console.log(`Horizon Rush multiplayer listening on ${PORT}`));
server.on('close', () => { clearInterval(heartbeat); clearInterval(stateBroadcast); });
