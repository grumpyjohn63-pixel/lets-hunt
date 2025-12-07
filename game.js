/********************************************************************
 *  Ultra-tiny WebRTC FPS — with automatic signaling (WebSocket)
 *  No dependencies except Three.js
 ********************************************************************/
const SIGNAL_SERVER = (location.protocol === 'https:' ? 'wss://' : 'ws://') + (location.hostname || 'localhost') + ':3000';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, innerWidth/innerHeight, 0.1, 1000);
camera.position.set(0, 1.6, 5);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
const canvas = renderer.domElement;

// ----- map: floor + 4 walls -----
const floor = new THREE.Mesh(
  new THREE.BoxGeometry(30, 0.2, 30),
  new THREE.MeshStandardMaterial({ color: 0x444444 })
);
floor.position.y = -0.1;
scene.add(floor);
const wallMat = new THREE.MeshStandardMaterial({ color: 0x888888 });
const walls = [
  { s: [30, 4, 0.2], p: [0, 2, -15] },
  { s: [30, 4, 0.2], p: [0, 2, 15] },
  { s: [0.2, 4, 30], p: [-15, 2, 0] },
  { s: [0.2, 4, 30], p: [15, 2, 0] }
];
walls.forEach(w => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(...w.s), wallMat);
  m.position.set(...w.p);
  scene.add(m);
});
scene.add(new THREE.AmbientLight(0xffffff, 0.6));

// ----- player -----
const player = { id: Math.random().toString(36).slice(2), x: 0, y: 1.6, z: 5, hp: 100 };
const others = new Map(); // id -> { mesh, data }

// local visible mesh (just for debugging / presence)
const geoPlayer = new THREE.BoxGeometry(0.6, 1.6, 0.6);
const matPlayer = new THREE.MeshStandardMaterial({ color: 0x00ff00 });
const myMesh = new THREE.Mesh(geoPlayer, matPlayer);
myMesh.position.set(player.x, player.y - 0.8, player.z);
scene.add(myMesh);

// ----- input -----
const keys = {};
window.addEventListener('keydown', e => keys[e.code] = true);
window.addEventListener('keyup', e => keys[e.code] = false);
let mx = 0, my = 0;

canvas.addEventListener('pointerdown', () => {
  canvas.requestPointerLock();
});
document.addEventListener('pointerlockchange', () => {});
document.addEventListener('mousemove', e => {
  if (document.pointerLockElement === canvas) {
    mx -= e.movementX * 0.002;
    my -= e.movementY * 0.002;
    my = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, my));
  }
});

// ----- shooting -----
const ray = new THREE.Raycaster();
window.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  if (document.pointerLockElement !== canvas) return;
  ray.setFromCamera(new THREE.Vector2(0, 0), camera);
  const targets = [...others.values()].map(o => o.mesh);
  const hits = ray.intersectObjects(targets, false);
  if (hits.length) {
    const who = hits[0].object.userData.id;
    send({ t: 'hit', v: who });
  }
});

// ----- signaling + WebRTC -----
let signalSock = null;
let pc = null;
let dc = null;
let roomId = null;
let isHost = false;

function connectSignaling(room) {
  roomId = room;
  signalSock = new WebSocket(SIGNAL_SERVER);
  return new Promise((resolve, reject) => {
    signalSock.onopen = () => {
      signalSock.send(JSON.stringify({ t: 'join', room: roomId, id: player.id }));
      resolve();
    };
    signalSock.onerror = (e) => reject(e);
    signalSock.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (err) { return; }
      if (m.t === 'signal' && m.data) {
        handleSignal(m.from, m.data);
      }
    };
  });
}

function sendSignal(data) {
  if (!signalSock || signalSock.readyState !== WebSocket.OPEN) return;
  signalSock.send(JSON.stringify({ t: 'signal', room: roomId, from: player.id, data }));
}

// wire sending of app-level game messages (via data channel)
function send(msg) {
  if (dc && dc.readyState === 'open') dc.send(JSON.stringify(msg));
}

// create the RTCPeerConnection and attach handlers
function createPeerConnection() {
  pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });

  pc.onicecandidate = (e) => {
    if (!e.candidate) return;
    sendSignal({ type: 'ice', candidate: e.candidate });
  };

  pc.onconnectionstatechange = () => {
    console.log('PC state:', pc.connectionState);
  };

  pc.ondatachannel = (e) => {
    dc = e.channel;
    setupDataChannel();
  };
}

// data channel helper
function setupDataChannel() {
  if (!dc) return;
  dc.onopen = () => {
    console.log('Data channel open');
    // announce presence to host if needed
    if (!isHost) send({ t: 'join', p: player });
  };
  dc.onmessage = (ev) => {
    try {
      const m = JSON.parse(ev.data);
      netMsg({ data: JSON.stringify(m) });
    } catch (err) { /* ignore */ }
  };
  dc.onclose = () => console.log('Data channel closed');
}

// Handle incoming signaling data
async function handleSignal(fromId, data) {
  if (!data || !data.type) return;

  if (data.type === 'offer') {
    if (!pc) createPeerConnection();
    await pc.setRemoteDescription(new RTCSessionDescription(data.desc));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    sendSignal({ type: 'answer', desc: pc.localDescription });
  }

  if (data.type === 'answer') {
    if (!pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription(data.desc)).catch(console.warn);
  }

  if (data.type === 'ice') {
    if (!pc) return;
    try {
      await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
    } catch (err) {
      console.warn('addIceCandidate failed', err);
    }
  }
}

// API: Start (host) / Join (peer)
function start() {
  isHost = true;
  document.getElementById('connect').style.display = 'none';
  document.getElementById('hud').style.display = 'block';
  const room = Math.random().toString(36).slice(2);
  history.replaceState(null, null, '#' + room);
  connectSignaling(room).then(() => initHost(room)).catch(console.error);
}

function join() {
  const room = document.getElementById('joinCode').value.trim();
  if (!room) { alert('Enter room name'); return; }
  document.getElementById('connect').style.display = 'none';
  document.getElementById('hud').style.display = 'block';
  connectSignaling(room).then(() => initPeer(room)).catch(console.error);
}

// init host: create data channel and offer
async function initHost(room) {
  createPeerConnection();
  dc = pc.createDataChannel('game', { ordered: false, maxRetransmits: 0 });
  setupDataChannel();

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  // send offer to signaling server (it relays to peers)
  sendSignal({ type: 'offer', desc: pc.localDescription });
}

// init peer: wait for offer via signaling -> handled in handleSignal
function initPeer(room) {
  createPeerConnection();
  // peer waits for the incoming 'offer' message and the handler will create answer
}

// ---------- common message handling for peers ----------
function netMsg(ev) {
  const raw = (typeof ev === 'string') ? ev : ev.data;
  let m;
  try { m = JSON.parse(raw); } catch (err) { return; }

  if (m.t === 'state') {
    others.forEach(o => scene.remove(o.mesh));
    others.clear();
    (m.players || []).forEach(p => { if (p.id === player.id) return; addOrUpdateOther(p); });
    document.getElementById('count').textContent = 1 + others.size;
  }

  if (m.t === 'move') {
    const o = others.get(m.id);
    if (o) {
      o.data.x = m.x; o.data.y = m.y; o.data.z = m.z;
      o.mesh.position.set(m.x, m.y - 0.8, m.z);
    } else {
      addOrUpdateOther({ id: m.id, x: m.x, y: m.y, z: m.z, hp: m.hp ?? 100 });
    }
  }

  if (m.t === 'hit') {
    if (m.v === player.id) {
      player.hp = Math.max(0, player.hp - 20);
      document.getElementById('hp').textContent = player.hp;
    } else {
      const t = others.get(m.v);
      if (t) t.data.hp = Math.max(0, (t.data.hp || 100) - 20);
    }
  }

  if (m.t === 'join' && isHost) {
    const p = m.p;
    if (p && p.id && p.id !== player.id) {
      addOrUpdateOther(p);
      send({ t: 'state', players: [player, ...[...others.values()].map(o => o.data)] });
    }
  }
}

// helper to add/update other player
function addOrUpdateOther(p) {
  let entry = others.get(p.id);
  if (!entry) {
    const mesh = new THREE.Mesh(geoPlayer, matPlayer.clone());
    mesh.material.color.setHex(0xff0000);
    mesh.userData.id = p.id;
    mesh.position.set(p.x, p.y - 0.8, p.z);
    scene.add(mesh);
    entry = { mesh, data: { ...p } };
    others.set(p.id, entry);
  } else {
    entry.data = { ...entry.data, ...p };
    entry.mesh.position.set(p.x, p.y - 0.8, p.z);
  }
  document.getElementById('count').textContent = 1 + others.size;
}

// ---------- loop ----------
let last = performance.now();
function animate(ts) {
  requestAnimationFrame(animate);
  const dt = ts - last; last = ts;
  const dtSec = Math.min(0.05, dt / 1000);

  const speed = 3.0;
  let dx = 0, dz = 0;
  if (keys['KeyW']) dz -= 1;
  if (keys['KeyS']) dz += 1;
  if (keys['KeyA']) dx -= 1;
  if (keys['KeyD']) dx += 1;
  if (dx !== 0 || dz !== 0) {
    const len = Math.hypot(dx, dz) || 1;
    dx /= len; dz /= len;
    const forward = dz * speed * dtSec;
    const strafe = dx * speed * dtSec;
    const fx = Math.sin(mx) * forward + Math.cos(mx) * strafe;
    const fz = Math.cos(mx) * forward - Math.sin(mx) * strafe;
    player.x += fx;
    player.z += fz;
  }

  myMesh.position.x = player.x; myMesh.position.z = player.z;
  camera.position.set(player.x, player.y, player.z);
  camera.rotation.set(my, mx, 0, 'YXZ');

  if (dc && dc.readyState === 'open') {
    send({ t: 'move', id: player.id, x: player.x, y: player.y, z: player.z, hp: player.hp });
  }

  renderer.render(scene, camera);
}
requestAnimationFrame(animate);

window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});