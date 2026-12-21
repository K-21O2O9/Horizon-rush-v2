'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomManager } = require('../server/rooms');
const sock = { readyState:1, send(){} };
test('private room caps at four players and requires code', () => {
  const m = new RoomManager();
  const r = m.create({id:'a',name:'A',socket:sock},'survival',true);
  assert.equal(r.players.length,1);
  for (const id of ['b','c','d']) m.joinPrivate({id,name:id,socket:sock},r.id);
  assert.equal(m.snapshot(m.rooms.get(r.id)).players.length,4);
  assert.throws(()=>m.joinPrivate({id:'e',name:'E',socket:sock},r.id),/full/);
});
test('public matchmaking reuses waiting rooms for same mode', () => {
  const m = new RoomManager();
  const a=m.joinPublic({id:'a',name:'A',socket:sock},'distance');
  const b=m.joinPublic({id:'b',name:'B',socket:sock},'distance');
  assert.equal(a.id,b.id);
  assert.equal(b.players.length,2);
});
test('distance target is within inclusive 1000–3000 metre bounds', () => {
  const m = new RoomManager();
  for(let i=0;i<100;i++){const r=m.create({id:'u'+i,name:'Runner',socket:sock},'distance');assert.ok(r.targetDistance>=1000&&r.targetDistance<=3000);}
});
test('survival declares final remaining player winner', () => {
  const m = new RoomManager();
  const r=m.create({id:'a',name:'A',socket:sock},'survival',true);
  for(const id of ['b','c'])m.joinPrivate({id,name:id,socket:sock},r.id);
  m.start('a'); const room=m.rooms.get(r.id); clearTimeout(room.timer); room.status='racing';
  m.eliminate('a');m.eliminate('b');
  assert.equal(room.status,'finished');assert.equal(room.winnerId,'c');
});

test('only the room host can start a race and host transfers on leave', () => {
  const m = new RoomManager();
  const r = m.create({id:'host',name:'Host',socket:sock},'survival',true);
  m.joinPrivate({id:'guest',name:'Guest',socket:sock},r.id);
  assert.throws(()=>m.start('guest'),/Only the room host/);
  m.leave('host');
  assert.equal(m.snapshot(m.rooms.get(r.id)).hostId,'guest');
  assert.throws(()=>m.start('guest'),/At least 2 players/);
});

test('countdown is cancelled when the room drops below two players', () => {
  const m = new RoomManager();
  const r = m.create({id:'a',name:'A',socket:sock},'survival',true);
  m.joinPrivate({id:'b',name:'B',socket:sock},r.id);
  m.start('a');
  const room = m.rooms.get(r.id);
  assert.equal(room.status,'countdown');
  m.leave('b');
  assert.equal(room.status,'waiting');
  assert.equal(room.timer,null);
});

test('distance race finishes with no winner when all runners are eliminated', () => {
  const m = new RoomManager();
  const r = m.create({id:'a',name:'A',socket:sock},'distance',true);
  m.joinPrivate({id:'b',name:'B',socket:sock},r.id);
  m.start('a');
  const room = m.rooms.get(r.id);
  clearTimeout(room.timer);
  room.status = 'racing';
  m.eliminate('a');
  m.eliminate('b');
  assert.equal(room.status,'finished');
  assert.equal(room.winnerId,null);
});


test('race snapshots retain bounded live position and animation state', () => {
  const m = new RoomManager();
  const a = m.create({id:'a',name:'A',socket:sock},'survival',true);
  m.joinPrivate({id:'b',name:'B',socket:sock},a.id);
  m.start('a');
  const room = m.rooms.get(a.id);
  clearTimeout(room.timer); room.status = 'racing'; room.startedAt = Date.now() - 1000;
  m.update('b', {progress:12, state:'fall', worldY:-145, offset:52, rotation:0.4});
  const b = m.snapshot(room).players.find(p => p.id === 'b');
  assert.equal(b.progress,12); assert.equal(b.state,'fall');
  assert.equal(b.worldY,-145); assert.equal(b.offset,52); assert.equal(b.rotation,0.4);
  m.update('b', {progress:13, state:'run', worldY:9000, offset:999, rotation:99});
  const bounded = m.snapshot(room).players.find(p => p.id === 'b');
  assert.equal(bounded.worldY,2000); assert.equal(bounded.offset,200);
  assert.ok(bounded.rotation <= Math.PI * 2);
});


test('every room member including host receives the same authoritative player roster', () => {
  const received = new Map();
  const socketFor = id => ({ readyState:1, send(raw) { const message=JSON.parse(raw); const list=received.get(id)||[]; list.push(message); received.set(id,list); } });
  const m = new RoomManager();
  const host={id:'host',name:'Host',socket:socketFor('host')};
  const room=m.create(host,'survival',true);
  for (const id of ['p2','p3','p4']) m.joinPrivate({id,name:id.toUpperCase(),socket:socketFor(id)},room.id);
  m.start('host');
  const state=m.rooms.get(room.id); clearTimeout(state.timer); state.status='racing'; state.startedAt=Date.now()-1000;
  for (const player of state.players.values()) player.updatedAt=Date.now()-1000;
  for (const id of ['host','p2','p3','p4']) m.update(id,{progress:5,worldX:300+id.length,worldY:-50,state:'jump'});
  m.broadcastStates();
  const expected=['host','p2','p3','p4'].sort();
  for (const id of expected) {
    const packet=received.get(id).filter(x=>x.type==='race:state').at(-1);
    assert.ok(packet,'each connected player receives a race state');
    assert.deepEqual(packet.players.map(p=>p.id).sort(),expected);
    assert.equal(packet.players.find(p=>p.id==='host').worldX,304);
    assert.ok(packet.sequence>0);
  }
});

test('world coordinates are preserved in authoritative player snapshots', () => {
  const m=new RoomManager(); const room=m.create({id:'host',name:'Host',socket:sock},'survival',true);
  m.joinPrivate({id:'guest',name:'Guest',socket:sock},room.id);
  m.start('host'); const state=m.rooms.get(room.id); clearTimeout(state.timer); state.status='racing'; state.startedAt=Date.now()-1000;
  state.players.get('guest').updatedAt=Date.now()-1500;
  m.update('guest',{progress:8,worldX:1234,worldY:-220,offset:48,rotation:0.2});
  const player=m.snapshot(state).players.find(p=>p.id==='guest');
  assert.equal(player.worldX,1234); assert.equal(player.worldY,-220); assert.equal(player.sequence,2);
});


test('elimination advances the player snapshot sequence and broadcasts the full roster', () => {
  const messages=[]; const localSock={readyState:1,send(raw){messages.push(JSON.parse(raw));}};
  const m=new RoomManager(); const r=m.create({id:'host',name:'Host',socket:localSock},'survival',true);
  m.joinPrivate({id:'guest',name:'Guest',socket:localSock},r.id);
  m.start('host'); const room=m.rooms.get(r.id); clearTimeout(room.timer); room.status='racing';
  const before=room.players.get('guest').sequence;
  m.eliminate('guest');
  const after=room.players.get('guest');
  assert.equal(after.sequence,before+1);
  const event=messages.filter(x=>x.type==='player:eliminated').at(-1);
  assert.deepEqual(event.players.map(p=>p.id).sort(),['guest','host']);
  assert.equal(event.players.find(p=>p.id==='guest').alive,false);
});


test('host can restart a finished race in the same room with all players reset', () => {
  const messages = [];
  const localSock = { readyState:1, send(raw) { messages.push(JSON.parse(raw)); } };
  const m = new RoomManager();
  const created = m.create({id:'host',name:'Host',socket:localSock},'distance',true);
  m.joinPrivate({id:'guest',name:'Guest',socket:localSock},created.id);
  const room = m.rooms.get(created.id);
  room.status = 'racing'; room.startedAt = Date.now() - 5000;
  m.update('host',{progress:500,worldX:900});
  m.update('guest',{progress:700,worldX:1200});
  room.status = 'finished'; room.winnerId = 'guest';
  room.players.get('host').alive = false;
  const previousSeed = room.seed;
  const previousTarget = room.targetDistance;
  const restarted = m.start('host');
  assert.equal(restarted.id, created.id);
  assert.equal(restarted.status, 'countdown');
  assert.notEqual(room.seed, previousSeed);
  assert.ok(room.targetDistance >= 1000 && room.targetDistance <= 3000);
  assert.equal(room.winnerId, null);
  for (const player of restarted.players) {
    assert.equal(player.alive, true);
    assert.equal(player.progress, 0);
    assert.equal(player.worldX, 100);
    assert.equal(player.finishedAt, null);
  }
  assert.ok(restarted.players.every(p => p.sequence > 0));
  clearTimeout(room.timer);
});

test('only the host can restart a finished race', () => {
  const m = new RoomManager();
  const r = m.create({id:'host',name:'Host',socket:sock},'survival',true);
  m.joinPrivate({id:'guest',name:'Guest',socket:sock},r.id);
  const room = m.rooms.get(r.id); room.status = 'finished';
  assert.throws(() => m.start('guest'), /Only the room host/);
  assert.equal(room.status, 'finished');
});


test('player snapshots replicate equipped skin and effect selections', () => {
  const m = new RoomManager();
  const r = m.create({id:'host',name:'Host',socket:sock},'survival',true);
  m.joinPrivate({id:'guest',name:'Guest',socket:sock},r.id);
  m.start('host'); const room = m.rooms.get(r.id); clearTimeout(room.timer); room.status = 'racing'; room.startedAt = Date.now() - 1000;
  room.players.get('guest').updatedAt=Date.now()-1000;
  m.update('guest',{progress:12,worldX:580,worldY:-40,skin:37,effect:42});
  const guest = m.snapshot(room).players.find(p=>p.id==='guest');
  assert.equal(guest.progress,12); assert.equal(guest.worldX,580);
  assert.equal(guest.skin,37); assert.equal(guest.effect,42);
  m.update('guest',{progress:13,skin:999,effect:-5});
  const bounded = m.snapshot(room).players.find(p=>p.id==='guest');
  assert.equal(bounded.skin,49); assert.equal(bounded.effect,0);
});


test('authoritative world position determines the replicated metre distance', () => {
  const m = new RoomManager();
  const r = m.create({id:'host',name:'Host',socket:sock},'survival',true);
  m.joinPrivate({id:'guest',name:'Guest',socket:sock},r.id);
  m.start('host'); const room=m.rooms.get(r.id); clearTimeout(room.timer); room.status='racing'; room.startedAt=Date.now()-1000;
  room.players.get('guest').updatedAt=Date.now()-2000;
  m.update('guest',{progress:999,worldX:1300,worldY:-20});
  const player=m.snapshot(room).players.find(p=>p.id==='guest');
  assert.equal(player.worldX,1300);
  assert.equal(player.progress,30);
  m.update('guest',{progress:5000,worldX:1000000});
  const bounded=m.snapshot(room).players.find(p=>p.id==='guest');
  assert.ok(bounded.worldX < 3000, 'teleport-sized client jumps are rejected');
  assert.equal(bounded.progress,(bounded.worldX-100)/40);
});
