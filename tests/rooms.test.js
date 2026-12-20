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
