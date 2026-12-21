'use strict';
const crypto = require('node:crypto');
const MAX_PLAYERS = 4;
const MODES = new Set(['survival', 'distance']);
const code = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const seed = () => crypto.randomBytes(4).readUInt32BE(0);
const distance = () => 1000 + crypto.randomInt(0, 2001);

class RoomManager {
  constructor({ maxPlayers = MAX_PLAYERS, emptyTtlMs = 60000, onEvent = () => {} } = {}) {
    this.maxPlayers = maxPlayers; this.emptyTtlMs = emptyTtlMs; this.onEvent = onEvent;
    this.rooms = new Map(); this.userRooms = new Map();
  }
  create(user, mode, isPrivate = false) {
    if (!MODES.has(mode)) throw new Error('Unknown game mode');
    this.leave(user.id);
    let id; do { id = code(); } while (this.rooms.has(id));
    const room = { id, mode, private: !!isPrivate, seed: seed(), targetDistance: mode === 'distance' ? distance() : null,
      status: 'waiting', hostId: user.id, players: new Map(), createdAt: Date.now(), startedAt: null, winnerId: null, timer: null };
    this.rooms.set(id, room); this.joinRoom(room, user); return this.snapshot(room);
  }
  joinPublic(user, mode) {
    if (!MODES.has(mode)) throw new Error('Unknown game mode');
    this.leave(user.id);
    let room = [...this.rooms.values()].find(r => !r.private && r.mode === mode && r.status === 'waiting' && r.players.size < this.maxPlayers);
    if (!room) return this.create(user, mode, false);
    this.joinRoom(room, user); return this.snapshot(room);
  }
  joinPrivate(user, roomId) {
    this.leave(user.id); const room = this.rooms.get(String(roomId || '').toUpperCase());
    if (!room || !room.private) throw new Error('Private room not found');
    if (room.status !== 'waiting' || room.players.size >= this.maxPlayers) throw new Error('Room is full or already started');
    this.joinRoom(room, user); return this.snapshot(room);
  }
  joinRoom(room, user) {
    if (room.players.size >= this.maxPlayers) throw new Error('Room is full');
    const p = { id: user.id, name: String(user.name || 'Runner').slice(0, 20), socket: user.socket,
      alive: true, progress: 0, state: 'run', worldX: 100, worldY: 0, offset: 40, rotation: 0, skin: 0, effect: 0, sequence: 0, updatedAt: Date.now(), finishedAt: null };
    room.players.set(user.id, p); this.userRooms.set(user.id, room.id);
    this.broadcast(room, { type: 'room:update', room: this.snapshot(room) });
  }
  start(userId) {
    const room = this.getForUser(userId); if (!room) throw new Error('Not in a room');
    if (!['waiting', 'finished'].includes(room.status)) throw new Error('Race already started');
    if (room.hostId !== userId) throw new Error('Only the room host can start the race');
    if (room.players.size < 2) throw new Error('At least 2 players are required');
    clearTimeout(room.timer); room.timer = null;
    room.seed = seed(); room.targetDistance = room.mode === 'distance' ? distance() : null;
    room.winnerId = null; room.snapshotSequence = 0;
    for (const p of room.players.values()) {
      p.alive = true; p.progress = 0; p.state = 'run';
      p.worldX = 100; p.worldY = 0; p.offset = 40; p.rotation = 0;
      p.finishedAt = null; p.updatedAt = Date.now(); p.sequence++;
    }
    room.status = 'countdown'; room.startedAt = Date.now();
    this.broadcast(room, { type: 'race:countdown', seconds: 3, mode: room.mode, seed: room.seed, targetDistance: room.targetDistance });
    room.timer = setTimeout(() => { room.status = 'racing'; room.startedAt = Date.now(); this.broadcast(room, { type: 'race:start', mode: room.mode, seed: room.seed, targetDistance: room.targetDistance, startedAt: room.startedAt, players: this.publicPlayers(room) }); }, 3000);
    return this.snapshot(room);
  }
  update(userId, data) {
    const room = this.getForUser(userId); if (!room || room.status !== 'racing') return;
    const p = room.players.get(userId); if (!p || !p.alive) return;
    const reportedProgress = Number(data.progress);
    const worldX = Number(data.worldX), worldY = Number(data.worldY), offset = Number(data.offset), rotation = Number(data.rotation), skin = Number(data.skin), effect = Number(data.effect);
    if (!Number.isFinite(worldX) && !Number.isFinite(reportedProgress)) return;
    // The runner's world coordinate is the source of truth. Distance uses the
    // same 40 world-units-per-metre scale as the game simulation.
    if (Number.isFinite(worldX)) {
      const elapsedMs = Math.max(1, Date.now() - p.updatedAt);
      const maxAdvance = elapsedMs * 0.95 + 28; // 950 world units/s plus packet jitter allowance
      const acceptedX = Math.max(p.worldX - 28, Math.min(p.worldX + maxAdvance, worldX));
      p.worldX = Math.max(100, Math.min(10000000, acceptedX));
      p.progress = Math.max(p.progress, (p.worldX - 100) / 40);
    } else {
      const elapsedSeconds = Math.max(0, (Date.now() - room.startedAt) / 1000);
      const plausibleMax = elapsedSeconds * 20 + 35;
      p.progress = Math.max(p.progress, Math.min(plausibleMax, 1000000, Math.max(0, reportedProgress)));
    }
    p.state = ['run','jump','fall','dash','flip','slide'].includes(data.state) ? data.state : 'run';
    if (Number.isFinite(worldY)) p.worldY = Math.max(-2000, Math.min(2000, worldY));
    if (Number.isFinite(offset)) p.offset = Math.max(0, Math.min(200, offset));
    if (Number.isFinite(rotation)) p.rotation = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, rotation));
    if (Number.isInteger(skin)) p.skin = Math.max(0, Math.min(49, skin));
    if (Number.isInteger(effect)) p.effect = Math.max(0, Math.min(49, effect));
    p.updatedAt = Date.now(); p.sequence++;
    if (room.mode === 'distance' && p.progress >= room.targetDistance) {
      p.finishedAt = Date.now(); p.alive = false;
      if (!room.winnerId) room.winnerId = userId;
      this.finishIfDone(room);
    }
    // State is published on the server's fixed snapshot cadence to every room member.
  }
  eliminate(userId, reason = 'eliminated') {
    const room = this.getForUser(userId); if (!room || room.status !== 'racing') return;
    const p = room.players.get(userId); if (!p || !p.alive) return;
    p.alive = false; p.state = 'eliminated'; p.updatedAt = Date.now(); p.sequence++;
    this.broadcast(room, { type: 'player:eliminated', playerId: userId, reason, players: this.publicPlayers(room) });
    this.finishIfDone(room);
  }
  finishIfDone(room) {
    const alive = [...room.players.values()].filter(p => p.alive);
    if (room.mode === 'survival' && alive.length <= 1) {
      room.status = 'finished'; room.winnerId = alive[0]?.id || null;
    } else if (room.mode === 'distance' && (room.winnerId || alive.length === 0)) room.status = 'finished';
    if (room.status === 'finished') this.broadcast(room, { type: 'race:finished', winnerId: room.winnerId, players: this.publicPlayers(room) });
  }
  leave(userId) {
    const room = this.getForUser(userId); if (!room) return;
    const p = room.players.get(userId); room.players.delete(userId); this.userRooms.delete(userId);
    if (room.hostId === userId) room.hostId = room.players.keys().next().value || null;
    if (room.status === 'countdown' && room.players.size < 2) {
      clearTimeout(room.timer); room.timer = null; room.status = 'waiting'; room.startedAt = null;
    }
    if (room.status === 'racing' && p?.alive) this.finishIfDone(room);
    this.broadcast(room, { type: 'room:update', room: this.snapshot(room) });
    if (!room.players.size) {
      clearTimeout(room.timer); room.timer = setTimeout(() => { if (!room.players.size) this.rooms.delete(room.id); }, this.emptyTtlMs);
    }
  }
  getForUser(userId) { const id = this.userRooms.get(userId); return id ? this.rooms.get(id) : null; }
  publicPlayers(room) { return [...room.players.values()].map(({ id, name, alive, progress, state, worldX, worldY, offset, rotation, skin, effect, sequence, updatedAt, finishedAt }) => ({ id, name, alive, progress, state, worldX, worldY, offset, rotation, skin, effect, sequence, updatedAt, finishedAt })); }
  broadcastStates() {
    const serverTime = Date.now();
    for (const room of this.rooms.values()) {
      if (room.status !== 'racing') continue;
      room.snapshotSequence = (room.snapshotSequence || 0) + 1;
      this.broadcast(room, { type: 'race:state', sequence: room.snapshotSequence, serverTime, players: this.publicPlayers(room), winnerId: room.winnerId });
    }
  }
  snapshot(room) { return { id: room.id, mode: room.mode, private: room.private, status: room.status, hostId: room.hostId, seed: room.seed, targetDistance: room.targetDistance, players: this.publicPlayers(room), maxPlayers: this.maxPlayers }; }
  broadcast(room, msg) { for (const p of room.players.values()) if (p.socket?.readyState === 1) p.socket.send(JSON.stringify(msg)); }
}
module.exports = { RoomManager, MODES };
