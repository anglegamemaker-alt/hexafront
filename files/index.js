// index.js - HEXAFRONT.IO v1.4 - Room System + File Persistence
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { GameRoom } = require('./game/GameRoom');
const { MatchQueue } = require('./matchmaking/MatchQueue');
const { UNIT_TYPES } = require('./game/Units');
const { BotBrain, estimateBotSkill } = require('./ai/BotBrain');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
app.use(express.static(path.join(__dirname, '../../client')));
app.use(express.json());

const DATA_FILE = path.join(__dirname, '../../data/accounts.json');

const connections = new Map();
const accounts = new Map();
const nickToAccount = new Map();
const gameRooms = new Map();
const customRooms = new Map();
const quickQueue = new MatchQueue();
const rankedQueue = new MatchQueue();

// === File Persistence ===
function loadAccounts() {
  try {
    const dir = path.dirname(DATA_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(DATA_FILE)) return;
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const acc of data) {
      accounts.set(acc.id, acc);
      nickToAccount.set(acc.nickname.toLowerCase(), acc.id);
    }
    console.log(`  Loaded ${accounts.size} accounts`);
  } catch (e) { console.error('Failed to load accounts:', e.message); }
}

function saveAccounts() {
  try {
    const dir = path.dirname(DATA_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const data = Array.from(accounts.values());
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (e) { console.error('Failed to save accounts:', e.message); }
}

// Auto-save every 60 seconds
setInterval(saveAccounts, 60000);

loadAccounts();

// === Tier System ===
const TIERS = [
  { name: 'Bronze', min: 0 },    // 0-799
  { name: 'Silver', min: 800 },   // 800-1199
  { name: 'Gold', min: 1200 },    // 1200-1599
  { name: 'Platinum', min: 1600 },// 1600-1999
  { name: 'Diamond', min: 2000 }, // 2000-2399
  { name: 'Master', min: 2400 }   // 2400+
];

function getTier(mmr) {
  let tier = TIERS[0];
  for (const t of TIERS) if (mmr >= t.min) tier = t;
  const next = TIERS[TIERS.indexOf(tier) + 1];
  const range = next ? next.min - tier.min : 400;
  const inTier = mmr - tier.min;
  const div = inTier < range * 0.25 ? 'IV' : inTier < range * 0.5 ? 'III' : inTier < range * 0.75 ? 'II' : 'I';
  return `${tier.name} ${div}`;
}

function hashPw(pw) { return crypto.createHash('sha256').update(pw + 'hexafront_salt').digest('hex'); }

function createAccount(nick, pwHash) {
  const id = uuidv4();
  const acc = {
    id, nickname: nick, passwordHash: pwHash,
    mmr: 1000, tier: getTier(1000), seasonBestTier: getTier(1000),
    placementState: { completed: false, played: 0, wins: 0, total: 5 },
    credits: 0, wins: 0, losses: 0, totalGames: 0,
    createdAt: Date.now()
  };
  accounts.set(id, acc);
  nickToAccount.set(nick.toLowerCase(), id);
  saveAccounts();
  return acc;
}

function sanitize(acc) {
  if (!acc) return null;
  const { passwordHash, ...s } = acc;
  return s;
}

// Generate 6-char room code
function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do { code = ''; for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)]; }
  while (customRooms.has(code));
  return code;
}

// === MMR Calculation (Elo-style) ===
function handleGameEnd(winnerId, pids, isRanked, playerAccounts) {
  // Clear roomId for all players so they can queue again
  for (const pid of pids) {
    const conn = connections.get(pid);
    if (conn) conn.roomId = null;
  }

  for (const pid of pids) {
    const accId = playerAccounts?.[pid];
    if (!accId) continue;
    const acc = accounts.get(accId);
    if (!acc) continue;
    const won = pid === winnerId;

    // Always track W/L
    if (won) acc.wins++; else acc.losses++;
    acc.totalGames++;

    if (isRanked) {
      // Placement phase: K=48, Normal: K=32
      const isPlacement = !acc.placementState.completed;
      const K = isPlacement ? 48 : 32;

      // Elo delta with some variance
      const base = won ? K * 0.65 : -(K * 0.55);
      const variance = (Math.random() - 0.5) * K * 0.2;
      const delta = Math.round(base + variance);

      acc.mmr = Math.max(0, acc.mmr + delta);

      // Placement tracking
      if (isPlacement) {
        acc.placementState.played++;
        if (won) acc.placementState.wins++;
        if (acc.placementState.played >= acc.placementState.total) {
          acc.placementState.completed = true;
          // Base MMR from placement wins: 800 + wins*160 (capped Gold I = 1599)
          const placementMmr = 800 + acc.placementState.wins * 160;
          acc.mmr = Math.min(placementMmr, 1599);
        }
      }

      // Credits: win=30, loss=10
      acc.credits += won ? 30 : 10;

      // Update tier
      const newTier = getTier(acc.mmr);
      acc.tier = newTier;

      // Season best
      const curTierIdx = TIERS.findIndex(t => newTier.startsWith(t.name));
      const bestTierIdx = TIERS.findIndex(t => acc.seasonBestTier.startsWith(t.name));
      if (curTierIdx > bestTierIdx || (curTierIdx === bestTierIdx && acc.mmr > (TIERS[bestTierIdx]?.min || 0))) {
        acc.seasonBestTier = newTier;
      }

      // Push update to connected player
      const conn = [...connections.values()].find(c => c.accountId === accId);
      if (conn?.ws?.readyState === 1) {
        conn.mmr = acc.mmr;
        conn.ws.send(JSON.stringify({
          type: 'mmr_update', mmr: acc.mmr, tier: acc.tier,
          credits: acc.credits, delta, won,
          placement: !acc.placementState.completed ? `${acc.placementState.played}/${acc.placementState.total}` : null
        }));
      }
    }
  }
  saveAccounts();
}

// === Match Helpers ===
function createMatch(p1, p2, isRanked) {
  const roomId = uuidv4();
  const wsSockets = new Map();
  wsSockets.set(p1.id, p1.ws); wsSockets.set(p2.id, p2.ws);
  const room = new GameRoom(roomId, [{ id: p1.id, name: p1.name }, { id: p2.id, name: p2.name }], wsSockets);
  room.isRanked = isRanked;
  room.playerAccounts = { [p1.id]: p1.accountId || null, [p2.id]: p2.accountId || null };
  room.onGameEnd = handleGameEnd;
  gameRooms.set(roomId, room);
  const c1 = connections.get(p1.id), c2 = connections.get(p2.id);
  if (c1) { c1.roomId = roomId; if (c1.botTimer) { clearTimeout(c1.botTimer); c1.botTimer = null; } }
  if (c2) { c2.roomId = roomId; if (c2.botTimer) { clearTimeout(c2.botTimer); c2.botTimer = null; } }
  const t1 = p1.accountId ? (accounts.get(p1.accountId)?.tier || 'Guest') : 'Guest';
  const t2 = p2.accountId ? (accounts.get(p2.accountId)?.tier || 'Guest') : 'Guest';
  p1.ws.send(JSON.stringify({ type: 'match_found', roomId, yourId: p1.id, isRanked, opponent: { name: p2.name, tier: t2 } }));
  p2.ws.send(JSON.stringify({ type: 'match_found', roomId, yourId: p2.id, isRanked, opponent: { name: p1.name, tier: t1 } }));
}

function spawnBotMatch(humanId, conn, skill) {
  const roomId = uuidv4(), aiId = uuidv4();
  const wsSockets = new Map();
  wsSockets.set(humanId, conn.ws);
  wsSockets.set(aiId, { readyState: 1, send: () => {} });
  const botNames = ['Guest_7A3F','Guest_B2E1','Guest_4C9D','Guest_8F6A','Guest_1D5B','Guest_E3C7','Guest_9B4E','Guest_3D7F','Guest_5K2M','Guest_6J8N'];
  const botName = botNames[Math.floor(Math.random() * botNames.length)];
  const room = new GameRoom(roomId, [{ id: humanId, name: conn.name }, { id: aiId, name: botName }], wsSockets);
  room.isRanked = false; room.isBot = true;
  room.playerAccounts = { [humanId]: conn.accountId || null, [aiId]: null };
  room.onGameEnd = handleGameEnd;
  gameRooms.set(roomId, room);
  conn.roomId = roomId;
  conn.ws.send(JSON.stringify({ type: 'match_found', roomId, yourId: humanId, isRanked: false, opponent: { name: botName, tier: 'Guest' } }));
  room.playerReady(humanId); room.playerReady(aiId);
  const bot = new BotBrain(room.engine, aiId, skill); bot.init();
  const bi = setInterval(() => { if (room.engine.gameOver || room._ended) { clearInterval(bi); return; } bot.tick(50); }, 50);
}

quickQueue.start((p1, p2) => createMatch(p1, p2, false));
rankedQueue.start((p1, p2) => createMatch(p1, p2, true));

// === WebSocket ===
wss.on('connection', (ws) => {
  const pid = uuidv4();
  const conn = { id: pid, ws, name: `Guest_${pid.substring(0, 4).toUpperCase()}`, mmr: 1000, roomId: null, accountId: null, isGuest: true, botTimer: null };
  connections.set(pid, conn);
  ws.send(JSON.stringify({ type: 'connected', playerId: pid, name: conn.name }));

  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const conn = connections.get(pid);
    if (!conn) return;

    switch (msg.type) {
      // === Auth ===
      case 'register': {
        const nick = (msg.nickname || '').trim(), pw = msg.password || '';
        if (!nick || nick.length < 2 || nick.length > 16) { ws.send(JSON.stringify({ type: 'register_result', success: false, error: 'Nickname must be 2-16 chars' })); break; }
        if (!pw || pw.length < 4) { ws.send(JSON.stringify({ type: 'register_result', success: false, error: 'Password must be 4+ chars' })); break; }
        if (nickToAccount.has(nick.toLowerCase())) { ws.send(JSON.stringify({ type: 'register_result', success: false, error: 'Nickname taken' })); break; }
        const acc = createAccount(nick, hashPw(pw));
        conn.accountId = acc.id; conn.isGuest = false; conn.name = acc.nickname; conn.mmr = acc.mmr;
        ws.send(JSON.stringify({ type: 'register_result', success: true }));
        ws.send(JSON.stringify({ type: 'login_success', account: sanitize(acc) }));
        break;
      }
      case 'login': {
        const nick = (msg.nickname || '').trim().toLowerCase(), pw = msg.password || '';
        const accId = nickToAccount.get(nick);
        if (!accId) { ws.send(JSON.stringify({ type: 'login_result', success: false, error: 'Account not found' })); break; }
        const acc = accounts.get(accId);
        if (!acc || acc.passwordHash !== hashPw(pw)) { ws.send(JSON.stringify({ type: 'login_result', success: false, error: 'Wrong password' })); break; }
        conn.accountId = acc.id; conn.isGuest = false; conn.name = acc.nickname; conn.mmr = acc.mmr;
        ws.send(JSON.stringify({ type: 'login_result', success: true }));
        ws.send(JSON.stringify({ type: 'login_success', account: sanitize(acc) }));
        break;
      }

      // === Queues ===
      case 'join_quick':
        quickQueue.join({ id: pid, name: conn.name, mmr: conn.mmr, ws, accountId: conn.accountId });
        ws.send(JSON.stringify({ type: 'queue_joined', mode: 'quick', queueSize: quickQueue.getQueueSize() }));
        // Bot fallback: random 5-20 seconds
        const botDelay = 5000 + Math.floor(Math.random() * 15000);
        conn.botTimer = setTimeout(() => {
          if (!conn.roomId && quickQueue.queue.some(p => p.id === pid)) {
            quickQueue.leave(pid);
            spawnBotMatch(pid, conn, estimateBotSkill(conn.accountId ? accounts.get(conn.accountId) : null));
          }
        }, botDelay);
        break;

      case 'join_ranked':
        if (conn.isGuest) { ws.send(JSON.stringify({ type: 'error', msg: 'Login required for Ranked' })); break; }
        rankedQueue.join({ id: pid, name: conn.name, mmr: accounts.get(conn.accountId)?.mmr || 1000, ws, accountId: conn.accountId });
        ws.send(JSON.stringify({ type: 'queue_joined', mode: 'ranked', queueSize: rankedQueue.getQueueSize() }));
        break;

      case 'leave_queue':
        quickQueue.leave(pid); rankedQueue.leave(pid);
        if (conn.botTimer) { clearTimeout(conn.botTimer); conn.botTimer = null; }
        ws.send(JSON.stringify({ type: 'queue_left' }));
        break;

      // === Custom Rooms ===
      case 'create_room': {
        const code = genRoomCode();
        customRooms.set(code, { hostId: pid, hostName: conn.name, hostWs: ws, code, hostAccountId: conn.accountId });
        ws.send(JSON.stringify({ type: 'room_created', code }));
        break;
      }

      case 'join_room': {
        const code = (msg.code || '').toUpperCase().trim();
        const room = customRooms.get(code);
        if (!room) { ws.send(JSON.stringify({ type: 'join_room_result', success: false, error: 'Room not found' })); break; }
        if (room.hostId === pid) { ws.send(JSON.stringify({ type: 'join_room_result', success: false, error: 'Cannot join own room' })); break; }
        // Remove room listing
        customRooms.delete(code);
        // Create match
        const hostConn = connections.get(room.hostId);
        if (!hostConn || hostConn.roomId) { ws.send(JSON.stringify({ type: 'join_room_result', success: false, error: 'Host unavailable' })); break; }
        ws.send(JSON.stringify({ type: 'join_room_result', success: true }));
        createMatch(
          { id: room.hostId, name: room.hostName, ws: room.hostWs, accountId: room.hostAccountId },
          { id: pid, name: conn.name, ws, accountId: conn.accountId },
          false
        );
        break;
      }

      case 'cancel_room': {
        // Find and remove any room hosted by this player
        for (const [code, room] of customRooms) {
          if (room.hostId === pid) { customRooms.delete(code); break; }
        }
        ws.send(JSON.stringify({ type: 'room_cancelled' }));
        break;
      }

      // === Tutorial ===
      case 'start_tutorial': {
        const roomId = uuidv4(), aiId = uuidv4();
        const wsSockets = new Map();
        wsSockets.set(pid, ws); wsSockets.set(aiId, { readyState: 1, send: () => {} });
        const room = new GameRoom(roomId, [{ id: pid, name: conn.name }, { id: aiId, name: 'Tutorial' }], wsSockets);
        room.isRanked = false; room.isBot = true; room.isTutorial = true;
        room.playerAccounts = {}; room.onGameEnd = () => {};
        gameRooms.set(roomId, room); conn.roomId = roomId;
        ws.send(JSON.stringify({ type: 'match_found', roomId, yourId: pid, isRanked: false, isTutorial: true, opponent: { name: 'Tutorial', tier: '—' } }));
        room.playerReady(pid); room.playerReady(aiId);
        const tutAI = { step: 0, wallPlaced: false };
        const ti = setInterval(() => {
          if (room.engine.gameOver || room._ended) { clearInterval(ti); return; }
          const aiP = room.engine.players[aiId]; if (!aiP) return;
          if (tutAI.step >= 2 && aiP.money >= 100) {
            const pids2 = Object.keys(room.engine.players);
            const ep = room.engine.players[pids2.find(p => p !== aiId)];
            if (ep) room.engine.spawnUnit(aiId, 'SMALL_CIRCLE', aiP.hqPosition.x + (ep.hqPosition.x - aiP.hqPosition.x) * 0.3, aiP.hqPosition.y + (ep.hqPosition.y - aiP.hqPosition.y) * 0.3);
          }
          if (tutAI.step === 5 && !tutAI.wallPlaced && aiP.money >= 200) {
            const pids2 = Object.keys(room.engine.players);
            const ep = room.engine.players[pids2.find(p => p !== aiId)];
            if (ep) { room.engine.spawnUnit(aiId, 'WALL', (aiP.hqPosition.x + ep.hqPosition.x) / 2, (aiP.hqPosition.y + ep.hqPosition.y) / 2); tutAI.wallPlaced = true; }
          }
          if (tutAI.step >= 6 && aiP.money >= 100) {
            const t = ['SMALL_CIRCLE','SMALL_CIRCLE','LARGE_CIRCLE'][Math.floor(Math.random() * 3)];
            const pids2 = Object.keys(room.engine.players);
            const ep = room.engine.players[pids2.find(p => p !== aiId)];
            if (ep) room.engine.spawnUnit(aiId, t, aiP.hqPosition.x + (ep.hqPosition.x - aiP.hqPosition.x) * 0.4 + (Math.random() - 0.5) * 3, aiP.hqPosition.y + (ep.hqPosition.y - aiP.hqPosition.y) * 0.4 + (Math.random() - 0.5) * 3);
          }
        }, 4000);
        room.tutAI = tutAI;
        break;
      }

      // === Game Input ===
      case 'game_input':
        if (conn.roomId) {
          const room = gameRooms.get(conn.roomId);
          if (room) {
            if (msg.action === 'tutorial_step' && room.tutAI) { room.tutAI.step = msg.step || 0; break; }
            const r = room.handleInput(pid, msg);
            ws.send(JSON.stringify({ type: 'input_result', action: msg.action, ...r }));
          }
        }
        break;

      // === In-game Chat ===
      case 'chat': {
        if (!conn.roomId) break;
        const text = (msg.text || '').trim().substring(0, 200); // max 200 chars
        if (!text) break;
        const room = gameRooms.get(conn.roomId);
        if (!room) break;
        const chatMsg = JSON.stringify({ type: 'chat', from: conn.name, text, pid });
        // Send to all players in room (including sender for confirmation)
        for (const [rpid, rws] of room.wsSockets) {
          if (rws.readyState === 1) rws.send(chatMsg);
        }
        break;
      }

      // === Profile ===
      case 'get_profile':
        if (!conn.accountId) { ws.send(JSON.stringify({ type: 'profile', data: null })); break; }
        ws.send(JSON.stringify({ type: 'profile', data: sanitize(accounts.get(conn.accountId)) }));
        break;

      case 'get_leaderboard': {
        const sorted = Array.from(accounts.values())
          .sort((a, b) => b.mmr - a.mmr).slice(0, 50)
          .map((a, i) => ({ rank: i + 1, nickname: a.nickname, tier: a.tier, mmr: a.mmr, wins: a.wins, losses: a.losses }));
        ws.send(JSON.stringify({ type: 'leaderboard', data: sorted }));
        break;
      }
    }
  });

  ws.on('close', () => {
    const c = connections.get(pid);
    if (c) {
      quickQueue.leave(pid); rankedQueue.leave(pid);
      if (c.botTimer) clearTimeout(c.botTimer);
      if (c.roomId) { const r = gameRooms.get(c.roomId); if (r) r.handleDisconnect(pid); }
      // Remove any hosted custom rooms
      for (const [code, room] of customRooms) { if (room.hostId === pid) customRooms.delete(code); }
    }
    connections.delete(pid);
  });
});

app.get('/api/status', (req, res) => res.json({ players: connections.size, rooms: gameRooms.size, customRooms: customRooms.size }));
server.listen(PORT, () => console.log(`\n  ◆ HEXAFRONT.IO v1.4 ◆  Port ${PORT}  http://localhost:${PORT}\n`));
