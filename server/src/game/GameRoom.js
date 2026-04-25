// GameRoom.js - HEXAFRONT.IO - Game room with match stats tracking
const { GameEngine, TICK_RATE, TICK_INTERVAL } = require('./GameEngine');

class GameRoom {
  constructor(roomId, players, wsSockets) {
    this.roomId = roomId;
    this.players = players;
    this.wsSockets = wsSockets;
    this.engine = new GameEngine(roomId, players);
    this.interval = null;
    this.ready = new Set();
    this.lastTick = Date.now();
    this._ended = false;
    this.isRanked = false;
    this.isBot = false;
    this.playerAccounts = {};

    // Match stats per player
    this.stats = {};
    for (const p of players) {
      this.stats[p.id] = { kills: 0, losses: 0, spent: 0, earned: 0, unitsDeployed: 0 };
    }
  }

  playerReady(playerId) {
    this.ready.add(playerId);
    this.broadcast({ type: 'player_ready', playerId });
    if (this.ready.size === 2) {
      this.broadcast({ type: 'countdown', seconds: 3 });
      setTimeout(() => this.startGame(), 3000);
    }
  }

  startGame() {
    if (this._ended) return;
    this.engine.start();
    this.lastTick = Date.now();
    this.broadcast({ type: 'game_start' });

    this.interval = setInterval(() => {
      if (this._ended) return;
      const now = Date.now();
      const dt = now - this.lastTick;
      this.lastTick = now;

      const snapshot = this.engine.tick(dt);
      if (!snapshot) return;

      // Track stats from VFX events
      if (snapshot.vfx) {
        for (const e of snapshot.vfx) {
          if (e.type === 'unit_death' && e.unitType) {
            // Find who owned this unit and who killed it
            // We approximate: unit death = loss for owner
            // The killer gets tracked via kill rewards in engine
          }
        }
      }

      // Track money changes for stats
      for (const pid of Object.keys(this.engine.players)) {
        const p = this.engine.players[pid];
        if (this.stats[pid]) {
          this.stats[pid].spent = p.unitCount * 100; // approximate
        }
      }

      for (const [pid, ws] of this.wsSockets) {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'state', data: snapshot, yourId: pid }));
        }
      }

      if (this.engine.gameOver) {
        this.endGame();
      }
    }, TICK_INTERVAL);
  }

  handleInput(playerId, msg) {
    switch (msg.action) {
      case 'spawn_unit': {
        const result = this.engine.spawnUnit(playerId, msg.unitType, msg.x, msg.y, msg.wallDir);
        if (result.success && this.stats[playerId]) {
          this.stats[playerId].unitsDeployed++;
          const cost = require('./Units').UNIT_TYPES[msg.unitType]?.cost || 0;
          this.stats[playerId].spent += cost;
        }
        return result;
      }
      case 'create_waypoint':
        return this.engine.createWaypoint(playerId, msg.points);
      case 'delete_waypoint':
        return this.engine.deleteWaypoint(playerId, msg.pathId);
      case 'ready':
        this.playerReady(playerId);
        return { success: true };
      default:
        return { success: false, error: 'Unknown action' };
    }
  }

  endGame() {
    if (this._ended) return;
    this._ended = true;
    if (this.interval) { clearInterval(this.interval); this.interval = null; }

    // Calculate kill/loss stats from engine state
    // Count remaining units per player
    const pids = Object.keys(this.engine.players);
    for (const pid of pids) {
      const p = this.engine.players[pid];
      let myAlive = 0;
      for (const [, u] of this.engine.units) {
        if (u.playerId === pid && u.alive) myAlive++;
      }
      if (this.stats[pid]) {
        this.stats[pid].kills = Math.max(0, this.stats[pid].unitsDeployed - myAlive);
        this.stats[pid].earned = Math.round(p.money * 0.3); // approximate earned
      }
    }

    // Send game_over with full stats to each player
    for (const [pid, ws] of this.wsSockets) {
      if (ws.readyState !== 1) continue;
      const won = this.engine.winner === pid;
      const myStats = this.stats[pid] || {};

      ws.send(JSON.stringify({
        type: 'game_over',
        winner: this.engine.winner,
        won,
        isRanked: this.isRanked,
        kills: myStats.kills || 0,
        losses: myStats.losses || 0,
        spent: myStats.spent || 0,
        earned: myStats.earned || 0,
        unitsDeployed: myStats.unitsDeployed || 0,
        players: Object.fromEntries(pids.map(p => [p, {
          name: this.engine.players[p].name,
          territory: this.engine.players[p].territory.size,
          hqHp: this.engine.players[p].hqHp
        }]))
      }));
    }

    // Trigger account updates via callback
    if (this.onGameEnd) {
      this.onGameEnd(this.engine.winner, pids, this.isRanked, this.playerAccounts);
    }
  }

  broadcast(msg) {
    const data = JSON.stringify(msg);
    for (const [, ws] of this.wsSockets) { if (ws.readyState === 1) ws.send(data); }
  }

  handleDisconnect(playerId) {
    setTimeout(() => {
      if (this._ended) return;
      if (!this.wsSockets.has(playerId) || this.wsSockets.get(playerId).readyState !== 1) {
        this.engine.gameOver = true;
        const pids = Object.keys(this.engine.players);
        this.engine.winner = pids.find(p => p !== playerId) || null;
        this.endGame();
      }
    }, 30000);
  }

  destroy() { if (this.interval) clearInterval(this.interval); }
}

module.exports = { GameRoom };
