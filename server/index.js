'use strict';
require('dotenv').config();
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { createRemoteJWKSet, jwtVerify } = require('jose');
const { RoomManager } = require('./rooms');
const PORT = Number(process.env.PORT || 10000);
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const manager = new RoomManager({ maxPlayers: Math.min(4, Math.max(2, Number(process.env.MAX_PLAYERS_PER_ROOM || 4))), emptyTtlMs: Number(process.env.ROOM_EMPTY_TTL_MS || 60000) });
let jwks;
if (SUPABASE_URL) jwks = createRemoteJWKSet(new URL(`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`));

async function authenticate(token) {
  if (!token) throw new Error('Sign in to your K210209 Studios account first.');
  if (!SUPABASE_URL) throw new Error('Server is not configured: SUPABASE_URL is missing.');
  const options = { algorithms: ['ES256','RS256','HS256'], audience: 'authenticated' };
  let payload;
  if (process.env.SUPABASE_JWT_SECRET) {
    const { jwtVerify: verify } = require('jose');
    ({ payload } = await verify(token, new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET), options));
  } else {
    ({ payload } = await jwtVerify(token, jwks, options));
  }
  if (!payload.sub) throw new Error('Invalid account token.');
  return { id: payload.sub, name: String(payload.user_metadata?.display_name || payload.user_metadata?.full_name || payload.email?.split('@')[0] || 'Runner').slice(0,20) };
}
const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.length && !allowedOrigins.includes(origin)) { res.writeHead(403); return res.end('Origin not allowed'); }
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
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
wss.on('connection', async (ws, req, url) => {
  try {
    const user = await authenticate(url.searchParams.get('token'));
    user.socket = ws; ws.user = user; ws.isAlive = true;
    ws.send(JSON.stringify({ type:'connected', user:{ id:user.id, name:user.name } }));
  } catch (e) { ws.send(JSON.stringify({ type:'error', message:e.message || 'Authentication failed' })); ws.close(1008, 'Authentication failed'); return; }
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
server.listen(PORT, '0.0.0.0', () => console.log(`Horizon Rush multiplayer listening on ${PORT}`));
server.on('close', () => clearInterval(heartbeat));
