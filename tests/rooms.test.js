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
