// BotBrain.js - HEXAFRONT.IO v1.3 Adaptive Guest AI
const { HexGrid } = require('../game/HexGrid');
const { UNIT_TYPES } = require('../game/Units');

const STRATEGY = { OPENING: 0, STABILIZE: 1, EXPAND: 2, BREAK: 3, FINISH: 4 };
const STRAT_NAMES = ['OPENING','STABILIZE','EXPAND','BREAK','FINISH'];
const OPENINGS = ['SCOUT_RUSH','STABLE_LINE','GREEDY_EXPAND','SAFE_RANGE'];

const OPENING_BUILDS = {
  SCOUT_RUSH: [
    { type: 'SMALL_CIRCLE', delay: 2000 },
    { type: 'SMALL_CIRCLE', delay: 4000 },
    { type: 'SMALL_EQUILATERAL', delay: 7000 }
  ],
  STABLE_LINE: [
    { type: 'LARGE_CIRCLE', delay: 3000 },
    { type: 'SMALL_SQUARE', delay: 5500 },
    { type: 'SMALL_CIRCLE', delay: 8000 }
  ],
  GREEDY_EXPAND: [
    { type: 'SMALL_CIRCLE', delay: 2000 },
    { type: 'SMALL_SQUARE', delay: 5000 },
    // outpost at ~20s handled by expand logic
  ],
  SAFE_RANGE: [
    { type: 'SMALL_SQUARE', delay: 2500 },
    { type: 'SMALL_DIAMOND', delay: 5000 },
    { type: 'SMALL_CIRCLE', delay: 8000 }
  ]
};

// Counter tables: enemy composition → priority units
const COUNTER_TABLE = {
  SWARM:    { pri: ['LARGE_CIRCLE','LARGE_SQUARE','SMALL_SQUARE'], sec: ['SMALL_CIRCLE','LARGE_EQUILATERAL'], ban: ['LONG_RECTANGLE','BATTERING_RAM'] },
  DEFENSE:  { pri: ['SMALL_EQUILATERAL','ISOSCELES_TRIANGLE','LONG_RECTANGLE'], sec: ['LARGE_EQUILATERAL','BATTERING_RAM'], ban: [] },
  HEAVY:    { pri: ['SMALL_DIAMOND','LARGE_DIAMOND','LONG_RECTANGLE'], sec: ['REGULAR_HEXAGON','LARGE_EQUILATERAL'], ban: ['SMALL_CIRCLE','SMALL_SQUARE'] },
  STRUCTURE:{ pri: ['BATTERING_RAM','LONG_RECTANGLE','REGULAR_HEXAGON'], sec: ['SMALL_EQUILATERAL','ISOSCELES_TRIANGLE'], ban: [] }
};

class BotBrain {
  constructor(engine, botPlayerId, skillLevel = 'Standard') {
    this.engine = engine;
    this.pid = botPlayerId;
    this.skill = skillLevel; // Low, Standard, Advanced, Sharp
    this.strategy = STRATEGY.OPENING;
    this.opening = OPENINGS[Math.floor(Math.random() * OPENINGS.length)];
    this.openingStep = 0;
    this.gameTime = 0;
    this.lastTactical = 0;    // 250ms
    this.lastStrategic = 0;   // 1000ms
    this.lastEmergency = 0;   // 100ms
    this.lastAction = 0;
    this.actionCooldown = 450;
    this.burstCount = 0;
    this.consecutiveUnit = { type: null, count: 0 };
    this.productionValue = {};  // track total spent per type
    this.totalSpent = 0;
    this.reserve = 300;
    this.recentLosses = [];     // { time, cost }
    this.recentKills = [];      // { time, reward }
    this.pathScores = new Map();
    this.defenseZones = [];
    this.pendingActions = [];
    this.enemyId = null;

    // Log data
    this.log = { opening: this.opening, pathCount: 0, buildings: 0, unitMix: {}, result: null };
  }

  init() {
    const pids = Object.keys(this.engine.players);
    this.enemyId = pids.find(id => id !== this.pid);
  }

  tick(dt) {
    this.gameTime += dt;
    const now = this.gameTime;

    // Process pending scheduled actions
    this._processPending(now);

    // Emergency loop (100ms)
    if (now - this.lastEmergency >= 100) {
      this.lastEmergency = now;
      this._emergencyCheck(now);
    }

    // Tactical loop (250ms)
    if (now - this.lastTactical >= 250) {
      this.lastTactical = now;
      this._tacticalTick(now);
    }

    // Strategic loop (1000ms)
    if (now - this.lastStrategic >= 1000) {
      this.lastStrategic = now;
      this._strategicTick(now);
    }
  }

  // === STATE EVALUATION ===
  _eval() {
    const me = this.engine.players[this.pid];
    const enemy = this.engine.players[this.enemyId];
    if (!me || !enemy) return null;

    const myUnits = [], enemyUnits = [];
    for (const [, u] of this.engine.units) {
      if (!u.alive) continue;
      if (u.playerId === this.pid) myUnits.push(u);
      else enemyUnits.push(u);
    }

    const myCons = [], enemyCons = [];
    for (const [, c] of this.engine.constructions) {
      if (!c.alive) continue;
      if (c.playerId === this.pid) myCons.push(c);
      else enemyCons.push(c);
    }

    // Enemy composition
    let eMelee = 0, eRanged = 0, eSiege = 0, eTotal = enemyUnits.length || 1;
    for (const u of enemyUnits) {
      if (u.combatType === 'melee' && !u.type?.targetOnlyConstruction) eMelee++;
      if (u.combatType === 'ranged') eRanged++;
      if (u.type?.targetOnlyConstruction || u.typeId === 'REGULAR_HEXAGON' || u.typeId === 'LONG_RECTANGLE') eSiege++;
    }

    // HQ threat: enemy units within 8 tiles of my HQ
    const hqThreat = enemyUnits.filter(u => {
      return HexGrid.pixelDistance(u.x, u.y, me.hqPosition.x, me.hqPosition.y) < 8;
    }).length;

    // Frontline distance
    let frontDist = 0;
    for (const u of myUnits) {
      const d = HexGrid.pixelDistance(u.x, u.y, me.hqPosition.x, me.hqPosition.y);
      if (d > frontDist) frontDist = d;
    }

    // Recent loss/kill ratio (last 10s)
    const cutoff = this.gameTime - 10000;
    const recentLossCost = this.recentLosses.filter(l => l.time > cutoff).reduce((s, l) => s + l.cost, 0);
    const recentKillReward = this.recentKills.filter(k => k.time > cutoff).reduce((s, k) => s + k.reward, 0);

    // Blocked paths
    let blockedPaths = 0;
    for (const wp of me.waypoints) {
      for (const ec of enemyCons) {
        for (let i = 0; i < wp.points.length - 1; i++) {
          const d = this._ptSegDist(ec.x, ec.y, wp.points[i].x, wp.points[i].y, wp.points[i+1]?.x || wp.points[i].x, wp.points[i+1]?.y || wp.points[i].y);
          if (d < 2) { blockedPaths++; break; }
        }
      }
    }

    // Enemy composition type
    let enemyType = 'SWARM';
    if (eMelee / eTotal >= 0.6) enemyType = 'SWARM';
    else if (eRanged / eTotal >= 0.4) enemyType = 'DEFENSE';
    else if (eSiege >= 2) enemyType = 'HEAVY';
    if (enemyCons.length >= 4) enemyType = 'STRUCTURE';

    return {
      money: me.money, paths: me.waypoints.length,
      hqThreat, frontDist, recentLossCost, recentKillReward,
      myUnits, enemyUnits, myCons, enemyCons,
      eMelee, eRanged, eSiege, eTotal, enemyType,
      blockedPaths, territory: me.territory.size,
      enemyTerritory: enemy.territory.size,
      me, enemy
    };
  }

  // === STRATEGIC TICK (1s) - choose strategy mode ===
  _strategicTick(now) {
    const s = this._eval();
    if (!s) return;

    // Opening phase
    if (now < 45000 && s.hqThreat < 4) {
      this.strategy = STRATEGY.OPENING;
      this._doOpening(s, now);
      return;
    }

    // STABILIZE check
    if (s.hqThreat >= 4 || (s.recentLossCost > s.recentKillReward * 1.5 && s.recentLossCost > 100)) {
      this.strategy = STRATEGY.STABILIZE;
      this.reserve = 500;
      this._doStabilize(s, now);
      return;
    }

    // FINISH check
    const distToEnemyHQ = HexGrid.pixelDistance(s.me.hqPosition.x, s.me.hqPosition.y, s.enemy.hqPosition.x, s.enemy.hqPosition.y);
    if (s.blockedPaths === 0 && s.recentKillReward > s.recentLossCost * 1.2 && (s.territory > s.enemyTerritory || s.enemy.hqHp < 600)) {
      this.strategy = STRATEGY.FINISH;
      this.reserve = 300;
      this._doFinish(s, now);
      return;
    }

    // BREAK check
    if (s.blockedPaths >= 1 && s.money >= 3000) {
      this.strategy = STRATEGY.BREAK;
      this.reserve = 1000;
      this._doBreak(s, now);
      return;
    }

    // EXPAND check
    if (s.frontDist >= 12 && s.hqThreat <= 1 && s.money >= 900 && s.recentLossCost < s.recentKillReward * 1.2) {
      this.strategy = STRATEGY.EXPAND;
      this.reserve = 700;
      this._doExpand(s, now);
      return;
    }

    // Default: produce units based on counter
    this._produceCounterUnits(s, now);
    this._maybeManagePaths(s, now);
  }

  // === TACTICAL TICK (250ms) ===
  _tacticalTick(now) {
    const s = this._eval();
    if (!s) return;

    // ALWAYS ensure at least one path exists
    if (s.paths === 0) {
      this._createMainPath(s);
    }

    // Early game: create path immediately at 2 seconds
    if (now > 2000 && now < 5000 && s.paths === 0) {
      this._createMainPath(s);
    }

    // Defense placement if needed
    if (s.hqThreat >= 2) {
      this._placeDefense(s, now);
    }

    // Mid-game: consider adding flanking paths
    if (now > 60000 && s.paths < 2 && s.money > 300 && Math.random() < 0.05) {
      this._maybeManagePaths(s, now);
    }
  }

  // === EMERGENCY (100ms) ===
  _emergencyCheck(now) {
    const me = this.engine.players[this.pid];
    if (!me) return;
    const enemyNearHQ = [];
    for (const [, u] of this.engine.units) {
      if (u.playerId === this.pid || !u.alive) continue;
      if (HexGrid.pixelDistance(u.x, u.y, me.hqPosition.x, me.hqPosition.y) < 5) {
        enemyNearHQ.push(u);
      }
    }
    if (enemyNearHQ.length >= 3 && me.money >= 200) {
      this._scheduleAction(now, this._humanDelay('emergency'), () => {
        this.engine.spawnUnit(this.pid, 'SMALL_SQUARE', me.hqPosition.x + this._jitter(), me.hqPosition.y + this._jitter());
      });
    }
  }

  // === STRATEGY IMPLEMENTATIONS ===
  _doOpening(s, now) {
    const build = OPENING_BUILDS[this.opening];
    if (!build) return;

    for (let i = this.openingStep; i < build.length; i++) {
      if (now >= build[i].delay && s.money >= (UNIT_TYPES[build[i].type]?.cost || 9999)) {
        this._scheduleAction(now, this._humanDelay('unit'), () => {
          const drop = this._getDropPoint(s);
          this.engine.spawnUnit(this.pid, build[i].type, drop.x, drop.y);
        });
        this.openingStep = i + 1;
        break;
      }
    }

    // Create main path if none
    if (s.paths === 0) this._createMainPath(s);
  }

  _doStabilize(s, now) {
    // Priority: defense units + walls + towers
    if (s.money >= 200 + this.reserve) {
      const defType = s.eMelee > s.eRanged ? 'SMALL_SQUARE' : 'SMALL_DIAMOND';
      this._scheduleAction(now, this._humanDelay('unit'), () => {
        const pos = this._getDefensePosition(s);
        this.engine.spawnUnit(this.pid, defType, pos.x, pos.y);
      });
    }
    // Place wall at choke toward enemy main path
    if (s.hqThreat >= 3 && s.money >= 200 + this.reserve && !this._recentBuild('WALL', 8000)) {
      this._scheduleAction(now, this._humanDelay('build'), () => {
        const pos = this._getWallPosition(s);
        const dir = this._chooseWallDir(s, pos);
        this.engine.spawnUnit(this.pid, 'WALL', pos.x, pos.y, dir);
        this._markBuild('WALL');
      });
    }
    // Place tower and fill it
    if (s.hqThreat >= 2 && s.money >= 400 + this.reserve && !this._recentBuild('TOWER', 12000)) {
      this._scheduleAction(now, this._humanDelay('build'), () => {
        const pos = this._getTowerPosition(s);
        this.engine.spawnUnit(this.pid, 'TOWER', pos.x, pos.y);
        this._markBuild('TOWER');
      });
      // Fill tower with square 6s later
      this._scheduleAction(now, this._humanDelay('build') + 6000, () => {
        const pos = this._getTowerPosition(s);
        this.engine.spawnUnit(this.pid, 'SMALL_SQUARE', pos.x + this._jitter(), pos.y + this._jitter());
      });
    }
    if (s.money >= 400 + this.reserve) this._produceCounterUnits(s, now);
  }

  _doExpand(s, now) {
    // Place outpost at frontline
    const myOutposts = s.myCons.filter(c => c.typeId === 'OUTPOST');
    if (s.money >= 300 + this.reserve && myOutposts.length < 3 && !this._recentBuild('OUTPOST', 15000)) {
      this._scheduleAction(now, this._humanDelay('build'), () => {
        const pos = this._getOutpostPosition(s);
        this.engine.spawnUnit(this.pid, 'OUTPOST', pos.x, pos.y);
        this._markBuild('OUTPOST');
        this.log.buildings++;
      });
      // Follow up: defense near outpost + new path from outpost
      this._scheduleAction(now, this._humanDelay('unit') + 2000, () => {
        const pos = this._getOutpostPosition(s);
        this.engine.spawnUnit(this.pid, 'SMALL_SQUARE', pos.x + this._jitter() * 2, pos.y + this._jitter() * 2);
      });
      this._scheduleAction(now, this._humanDelay('waypoint') + 4000, () => {
        const pos = this._getOutpostPosition(s);
        const ehq = s.enemy.hqPosition;
        this.engine.createWaypoint(this.pid, [
          { x: pos.x, y: pos.y },
          { x: (pos.x + ehq.x) / 2 + this._jitter() * 3, y: (pos.y + ehq.y) / 2 + this._jitter() * 3 },
          { x: ehq.x + this._jitter() * 2, y: ehq.y + this._jitter() * 2 }
        ]);
      });
    }
    this._produceCounterUnits(s, now);
  }

  _doBreak(s, now) {
    // Siege path: direct line to blocked area
    const siegeTypes = ['BATTERING_RAM', 'LONG_RECTANGLE', 'REGULAR_HEXAGON'];
    for (const t of siegeTypes) {
      const cost = UNIT_TYPES[t]?.cost || 9999;
      if (s.money >= cost + this.reserve) {
        this._scheduleAction(now, this._humanDelay('unit'), () => {
          const drop = this._getDropPoint(s);
          this._tryProduce(t, drop.x, drop.y);
        });
        break;
      }
    }
    // Flanking triangle support
    if (s.money >= 250 + this.reserve) {
      this._scheduleAction(now, this._humanDelay('unit') + 500, () => {
        const drop = this._getDropPoint(s);
        this._tryProduce('SMALL_EQUILATERAL', drop.x, drop.y);
      });
    }
    // Reconsider path: create siege path bypassing blocked area
    if (s.blockedPaths > 0 && Math.random() < 0.3) {
      this._scheduleAction(now, this._humanDelay('waypoint'), () => {
        const me = this.engine.players[this.pid];
        if (!me) return;
        const hq = me.hqPosition;
        const ehq = s.enemy.hqPosition;
        const angle = Math.atan2(ehq.y - hq.y, ehq.x - hq.x);
        const flank = angle + (Math.random() > 0.5 ? 0.6 : -0.6);
        const dist = HexGrid.pixelDistance(hq.x, hq.y, ehq.x, ehq.y);
        this.engine.createWaypoint(this.pid, [
          { x: hq.x + Math.cos(flank) * dist * 0.3, y: hq.y + Math.sin(flank) * dist * 0.3 },
          { x: ehq.x + Math.cos(flank) * 3, y: ehq.y + Math.sin(flank) * 3 }
        ]);
      });
    }
  }

  _doFinish(s, now) {
    // Focus fire: all resources into main path
    if (s.money >= 100 + this.reserve) {
      this._produceCounterUnits(s, now);
    }
    // Delete side paths, focus main
    if (s.paths > 1) {
      const me = this.engine.players[this.pid];
      // Keep only the path closest to enemy HQ
      let bestPath = null, bestScore = -Infinity;
      for (const wp of me.waypoints) {
        const lastPt = wp.points[wp.points.length - 1];
        const d = HexGrid.pixelDistance(lastPt.x, lastPt.y, s.enemy.hqPosition.x, s.enemy.hqPosition.y);
        const score = -d;
        if (score > bestScore) { bestScore = score; bestPath = wp; }
      }
      for (const wp of me.waypoints) {
        if (wp.id !== bestPath?.id && !wp.isLoop) {
          this._scheduleAction(now, this._humanDelay('waypoint'), () => {
            this.engine.deleteWaypoint(this.pid, wp.id);
          });
        }
      }
    }
  }

  // === PRODUCTION ===
  _produceCounterUnits(s, now) {
    const table = COUNTER_TABLE[s.enemyType] || COUNTER_TABLE.SWARM;
    const avail = s.money - this.reserve;
    if (avail < 100) return;

    // Pick from priority list
    let chosen = null;
    for (const t of table.pri) {
      const cost = UNIT_TYPES[t]?.cost || 9999;
      if (avail >= cost && !this._isBanned(t, table) && !this._isOverProduced(t)) {
        chosen = t;
        break;
      }
    }
    // Fallback to secondary
    if (!chosen) {
      for (const t of table.sec) {
        const cost = UNIT_TYPES[t]?.cost || 9999;
        if (avail >= cost && !this._isBanned(t, table) && !this._isOverProduced(t)) {
          chosen = t;
          break;
        }
      }
    }
    // Last fallback
    if (!chosen && avail >= 100) chosen = 'SMALL_CIRCLE';

    if (chosen) {
      this._scheduleAction(now, this._humanDelay('unit'), () => {
        const drop = this._getDropPoint(s);
        this._tryProduce(chosen, drop.x, drop.y);
      });
    }
  }

  _tryProduce(typeId, x, y) {
    const cost = UNIT_TYPES[typeId]?.cost || 9999;
    const me = this.engine.players[this.pid];
    if (!me || me.money < cost) return;

    // Consecutive check
    if (this.consecutiveUnit.type === typeId) {
      this.consecutiveUnit.count++;
      if (this.consecutiveUnit.count >= 5) return; // hard block
    } else {
      this.consecutiveUnit = { type: typeId, count: 1 };
    }

    this.engine.spawnUnit(this.pid, typeId, x, y);
    this.totalSpent += cost;
    this.productionValue[typeId] = (this.productionValue[typeId] || 0) + cost;
    this.log.unitMix[typeId] = (this.log.unitMix[typeId] || 0) + 1;
  }

  _isBanned(typeId, table) {
    return table.ban && table.ban.includes(typeId);
  }

  _isOverProduced(typeId) {
    if (this.totalSpent === 0) return false;
    const val = this.productionValue[typeId] || 0;
    const ratio = val / this.totalSpent;
    // Small circle cap 35%
    if (typeId === 'SMALL_CIRCLE' && ratio > 0.35) return true;
    // Heavy cap 45%
    if (['LONG_RECTANGLE','REGULAR_HEXAGON','BATTERING_RAM'].includes(typeId)) {
      const heavy = (this.productionValue['LONG_RECTANGLE'] || 0) +
                    (this.productionValue['REGULAR_HEXAGON'] || 0) +
                    (this.productionValue['BATTERING_RAM'] || 0);
      if (heavy / this.totalSpent > 0.45) return true;
    }
    // Consecutive penalty
    if (this.consecutiveUnit.type === typeId && this.consecutiveUnit.count >= 3) return true;
    return false;
  }

  // === PATHS ===
  _createMainPath(s) {
    const me = s.me;
    const enemy = s.enemy;
    const hq = me.hqPosition;
    const ehq = enemy.hqPosition;

    // 3-point path: from near HQ → mid → near enemy HQ
    const dx = ehq.x - hq.x, dy = ehq.y - hq.y;
    const points = [
      { x: hq.x + dx * 0.2 + (Math.random() - 0.5) * 2, y: hq.y + dy * 0.2 + (Math.random() - 0.5) * 2 },
      { x: hq.x + dx * 0.55 + (Math.random() - 0.5) * 3, y: hq.y + dy * 0.55 + (Math.random() - 0.5) * 3 },
      { x: ehq.x + this._jitter() * 2, y: ehq.y + this._jitter() * 2 }
    ];

    this.engine.createWaypoint(this.pid, points);
    this.log.pathCount++;
  }

  _maybeManagePaths(s, now) {
    const me = this.engine.players[this.pid];
    if (!me) return;
    const maxPaths = now < 120000 ? 1 : (now < 300000 ? 2 : 3);

    // Create flank path if under max
    if (s.paths < maxPaths && s.money >= 400 && Math.random() < 0.15) {
      const hq = s.me.hqPosition;
      const ehq = s.enemy.hqPosition;
      const angle = Math.atan2(ehq.y - hq.y, ehq.x - hq.x);
      const flankAngle = angle + (Math.random() > 0.5 ? 0.5 : -0.5);
      const dist = HexGrid.pixelDistance(hq.x, hq.y, ehq.x, ehq.y);

      this._scheduleAction(now, this._humanDelay('waypoint'), () => {
        this.engine.createWaypoint(this.pid, [
          { x: hq.x + Math.cos(flankAngle) * dist * 0.4, y: hq.y + Math.sin(flankAngle) * dist * 0.4 },
          { x: ehq.x + this._jitter() * 3, y: ehq.y + this._jitter() * 3 }
        ]);
      });
    }
  }

  // === DEFENSE ===
  _placeDefense(s, now) {
    if (s.money < 200 + this.reserve) return;
    const pos = this._getDefensePosition(s);
    const defType = s.eSiege > 0 ? 'SMALL_DIAMOND' :
                    s.eMelee > s.eRanged ? 'SMALL_SQUARE' : 'LARGE_SQUARE';
    const cost = UNIT_TYPES[defType]?.cost || 200;
    if (s.money < cost + this.reserve) return;

    this._scheduleAction(now, this._humanDelay('unit'), () => {
      this.engine.spawnUnit(this.pid, defType, pos.x + this._jitter(), pos.y + this._jitter());
    });
  }

  _getDefensePosition(s) {
    const hq = s.me.hqPosition;
    const toEnemy = Math.atan2(s.enemy.hqPosition.y - hq.y, s.enemy.hqPosition.x - hq.x);
    // Slightly offset from direct line for coverage
    const perpAngle = toEnemy + (Math.random() > 0.5 ? Math.PI / 4 : -Math.PI / 4);
    return {
      x: hq.x + Math.cos(toEnemy) * 3 + Math.cos(perpAngle) * this._jitter() * 2,
      y: hq.y + Math.sin(toEnemy) * 3 + Math.sin(perpAngle) * this._jitter() * 2
    };
  }

  _getWallPosition(s) {
    const hq = s.me.hqPosition;
    const toEnemy = Math.atan2(s.enemy.hqPosition.y - hq.y, s.enemy.hqPosition.x - hq.x);
    // Wall 2-4 tiles in front of HQ, perpendicular to enemy approach
    const dist = 2 + Math.random() * 2;
    return {
      x: hq.x + Math.cos(toEnemy) * dist + this._jitter(),
      y: hq.y + Math.sin(toEnemy) * dist + this._jitter()
    };
  }

  _chooseWallDir(s, pos) {
    // Pick wall direction perpendicular to enemy approach
    const hq = s.me.hqPosition;
    const angle = Math.atan2(s.enemy.hqPosition.y - hq.y, s.enemy.hqPosition.x - hq.x);
    // Normalize to 0-2PI
    const a = ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    // dir 0 = q-axis (~horizontal), dir 1 = r-axis (~vertical), dir 2 = s-axis (~diagonal)
    if (a > Math.PI * 0.8 && a < Math.PI * 1.2) return 1; // vertical wall blocks horizontal approach
    if (a > Math.PI * 1.5 || a < Math.PI * 0.3) return 1;
    return Math.random() > 0.5 ? 0 : 2;
  }

  _getTowerPosition(s) {
    const hq = s.me.hqPosition;
    const toEnemy = Math.atan2(s.enemy.hqPosition.y - hq.y, s.enemy.hqPosition.x - hq.x);
    // Tower behind walls, 2-3 tiles from HQ
    return {
      x: hq.x + Math.cos(toEnemy) * 2.5 + this._jitter(),
      y: hq.y + Math.sin(toEnemy) * 2.5 + this._jitter()
    };
  }

  _getOutpostPosition(s) {
    const hq = s.me.hqPosition;
    const toEnemy = Math.atan2(s.enemy.hqPosition.y - hq.y, s.enemy.hqPosition.x - hq.x);
    const dist = Math.min(s.frontDist * 0.65, 14);
    return {
      x: hq.x + Math.cos(toEnemy) * dist + this._jitter(),
      y: hq.y + Math.sin(toEnemy) * dist + this._jitter()
    };
  }

  // Build cooldown tracking
  _recentBuild(type, cooldownMs) {
    return this._buildTimers && this._buildTimers[type] && (this.gameTime - this._buildTimers[type]) < cooldownMs;
  }
  _markBuild(type) {
    if (!this._buildTimers) this._buildTimers = {};
    this._buildTimers[type] = this.gameTime;
    this.log.buildings = (this.log.buildings || 0) + 1;
  }

  _getDropPoint(s) {
    const me = s.me;
    const enemy = s.enemy;
    const hq = me.hqPosition;
    const toEnemy = Math.atan2(enemy.hqPosition.y - hq.y, enemy.hqPosition.x - hq.x);
    const dist = 5 + Math.random() * 5;
    return {
      x: hq.x + Math.cos(toEnemy) * dist + this._jitter(),
      y: hq.y + Math.sin(toEnemy) * dist + this._jitter()
    };
  }

  // === HUMAN-LIKE DELAYS & ERRORS ===
  _humanDelay(type) {
    const ranges = {
      emergency: [250, 450],
      unit: [450, 900],
      build: [800, 1400],
      waypoint: [900, 1800]
    };
    const [min, max] = ranges[type] || [450, 900];
    // Skill affects delay
    const mult = this.skill === 'Low' ? 1.4 : this.skill === 'Sharp' ? 0.7 : (this.skill === 'Advanced' ? 0.85 : 1.0);
    return (min + Math.random() * (max - min)) * mult;
  }

  _jitter() {
    return (Math.random() - 0.5) * 0.6; // 0.2-0.4 tile error
  }

  // === ACTION SCHEDULING ===
  _scheduleAction(now, delayMs, fn) {
    this.pendingActions.push({ executeAt: now + delayMs, fn });
  }

  _processPending(now) {
    const ready = this.pendingActions.filter(a => now >= a.executeAt);
    // Max 2 burst actions at 200ms, else 450ms min gap
    for (const action of ready) {
      if (now - this.lastAction < this.actionCooldown && this.burstCount >= 2) continue;
      try { action.fn(); } catch (e) { /* silently fail like a human misclick */ }
      this.lastAction = now;
      if (now - this.lastAction < 200) this.burstCount++;
      else this.burstCount = 0;
    }
    this.pendingActions = this.pendingActions.filter(a => now < a.executeAt);
  }

  // === UTILITY ===
  _ptSegDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return HexGrid.pixelDistance(px, py, ax, ay);
    let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return HexGrid.pixelDistance(px, py, ax + t * dx, ay + t * dy);
  }

  // Record events for loss/kill tracking
  onUnitDeath(unit) {
    if (unit.playerId === this.pid) {
      this.recentLosses.push({ time: this.gameTime, cost: unit.type?.cost || 0 });
      if (this.recentLosses.length > 50) this.recentLosses.shift();
    } else {
      this.recentKills.push({ time: this.gameTime, reward: unit.type?.killReward || 0 });
      if (this.recentKills.length > 50) this.recentKills.shift();
    }
  }
}

// === BOT SKILL ESTIMATOR ===
function estimateBotSkill(playerData) {
  if (!playerData) return 'Standard';
  // Based on recent performance
  const wr = playerData.wins / Math.max(1, playerData.wins + playerData.losses);
  if (playerData.mmr > 1600 || wr > 0.65) return 'Sharp';
  if (playerData.mmr > 1200 || wr > 0.55) return 'Advanced';
  if (playerData.mmr < 800 || wr < 0.35) return 'Low';
  return 'Standard';
}

module.exports = { BotBrain, estimateBotSkill };
