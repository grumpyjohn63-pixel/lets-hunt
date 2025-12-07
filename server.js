// server.js
// Tiny WebSocket signaling server. Relays signaling messages between clients in the same room.
// Run with: node server.js
const WebSocket = require('ws');

const PORT = process.env.PORT || 3000;
const wss = new WebSocket.Server({ port: PORT });
console.log(`Signaling server running on ws://localhost:${PORT}`);

const rooms = new Map(); // room -> Set of ws

function joinRoom(room, ws) {
  if (!rooms.has(room)) rooms.set(room, new Set());
  rooms.get(room).add(ws);
}

function leaveRoom(room, ws) {
  if (!rooms.has(room)) return;
  rooms.get(room).delete(ws);
  if (rooms.get(room).size === 0) rooms.delete(room);
}

wss.on('connection', (ws) => {
  ws._room = null;
  ws.on('message', (msg) => {
    let m;
    try { m = JSON.parse(msg); } catch (err) { return; }
    if (m.t === 'join' && m.room) {
      ws._room = m.room;
      joinRoom(m.room, ws);
      console.log(`Client joined room ${m.room}`);
      // notify other peers in the room that someone joined
      const payload = JSON.stringify({ t: 'peer-joined', room: m.room, id: m.id });
      rooms.get(m.room).forEach(s => { if (s !== ws && s.readyState === WebSocket.OPEN) s.send(payload); });
      return;
    }
    if (m.t === 'signal' && ws._room) {
      // relay to all other clients in the same room
      const room = ws._room;
      const data = JSON.stringify({ t: 'signal', from: m.from, data: m.data });
      rooms.get(room).forEach(s => { if (s !== ws && s.readyState === WebSocket.OPEN) s.send(data); });
      return;
    }
  });

  ws.on('close', () => {
    if (ws._room) {
      leaveRoom(ws._room, ws);
      console.log(`Client left room ${ws._room}`);
    }
  });
});