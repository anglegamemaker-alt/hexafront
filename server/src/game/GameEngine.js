// GameEngine.js - HEXAFRONT.IO v1.1 - Server-authoritative simulation
const { v4: uuidv4 } = require('uuid');
const { HexGrid } = require('./HexGrid');
const { UNIT_TYPES, ATTACK_PRIORITY, getDamageMultiplier, canAttack, ARMOR_TIER } = require('./Units');

const TICK_RATE = 20;
const TICK_INTERVAL = 1000 / TICK_RATE;
const INCOME_INTERVAL = 2000;
const INCOME_AMOUNT = 50;
const MAP_COLS = 30;
const MAP_ROWS = 20;
const HEX_SIZE = 1;
const GAME_DURATION = 600;
const UNIT_SIZE_SCALE = 0.5;
const SQUAD_SPACING = 0.8;
const ROUTE_BUFF_RANGE = 1;      // tiles from path center to get Route Momentum
const ROUTE_BUFF_GRACE = 0.5;    // seconds grace period after leaving route
const CHASE_MAX_DISTANCE = 4;    // max tiles from path before forced return
const ROUTE_SPEED_BONUS = 0.5;   // +50% speed on route
const ROUTE_COOLDOWN_BONUS = 0.2; // +20% cooldown recovery on route
const HQ_ARMOR_TIER = ARMOR_TIER.HEAVY;

class GameEngine {
  constructor(roomId, players) {
    this.roomId = roomId;
    this.players = {};
    this.grid = new HexGrid(MAP_COLS, MAP_ROWS);
    this.units = new Map();
    this.projectiles = [];
    this.vfxEvents = [];
    this.squads = new Map();
    this.constructions = new Map();
    this.tickCount = 0;
    this.gameTime = 0;
    this.gameStarted = false;
    this.gameOver = false;
    this.winner = null;
    this.lastIncomeTime = 0;

    players.forEach((p, idx) => {
      const side = idx === 0 ? 'bottom-left' : 'top-right';
      // Player 1: bottom-left (low q, high r). Player 2: top-right (high q, low r)
      const hqQ = side === 'bottom-left' ? 2 : MAP_COLS - 3;
      const hqR = side === 'bottom-left' ? MAP_ROWS - 3 : 2;
      const hqPos = HexGrid.axialToPixel(hqQ, hqR, HEX_SIZE);
      this.players[p.id] = {
        id: p.id, name: p.name || `Player${idx + 1}`, side,
        money: 500, hqHp: 1000,
        hqPosition: { q: hqQ, r: hqR, x: hqPos.x, y: hqPos.y },
        waypoints: [], territory: new Set(), unitCount: 0
      };
      for (let dq = -3; dq <= 3; dq++) {
        for (let dr = -3; dr <= 3; dr++) {
          if (HexGrid.distance(0, 0, dq, dr) <= 3) {
            const tq = hqQ + dq, tr = hqR + dr;
            if (this.grid.isValid(tq, tr)) {
              this.players[p.id].territory.add(`${tq},${tr}`);
              const tile = this.grid.getTile(tq, tr);
              if (tile) tile.territory = p.id;
            }
          }
        }
      }
    });
    this._createDefaultWaypoints();
  }

  _createDefaultWaypoints() {
    const pids = Object.keys(this.players);
    if (pids.length < 2) return;
    for (const pid of pids) {
      const me = this.players[pid];
      const enemy = this.players[pids.find(id => id !== pid)];
      me.waypoints.push({
        id: uuidv4(), playerId: pid,
        points: [
          { x: me.hqPosition.x, y: me.hqPosition.y },
          { x: enemy.hqPosition.x, y: enemy.hqPosition.y }
        ],
        isLoop: false, active: true, isDefault: true
      });
    }
  }

  start() { this.gameStarted = true; this.gameTime = 0; this.lastIncomeTime = 0; }

  tick(dt) {
    if (!this.gameStarted || this.gameOver) return null;
    this.tickCount++; this.gameTime += dt; this.vfxEvents = [];
    if (this.gameTime - this.lastIncomeTime >= INCOME_INTERVAL) {
      this.lastIncomeTime = this.gameTime;
      for (const pid of Object.keys(this.players)) this.players[pid].money += INCOME_AMOUNT;
    }
    this._updateUnits(dt);
    this._updateSquads(dt);
    this._updateProjectiles(dt);
    this._updateConstructions(dt);
    this._checkWinConditions();
    return this.getSnapshot();
  }

  // === ROUTE MOMENTUM ===
  _getDistanceToPath(unit) {
    const player = this.players[unit.playerId];
    const path = player.waypoints.find(w => w.id === unit.waypointPathId);
    if (!path || path.points.length < 2) return Infinity;

    let minDist = Infinity;
    for (let i = 0; i < path.points.length - 1; i++) {
      const a = path.points[i], b = path.points[i + 1];
      const dist = this._pointToSegmentDist(unit.x, unit.y, a.x, a.y, b.x, b.y);
      if (dist < minDist) minDist = dist;
    }
    return minDist;
  }

  _pointToSegmentDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return HexGrid.pixelDistance(px, py, ax, ay);
    let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return HexGrid.pixelDistance(px, py, ax + t * dx, ay + t * dy);
  }

  _updateRouteMomentum(unit, dtSec) {
    const distToPath = this._getDistanceToPath(unit);
    if (distToPath <= ROUTE_BUFF_RANGE) {
      unit.onRoute = true;
      unit.routeGraceTimer = ROUTE_BUFF_GRACE;
    } else {
      if (unit.routeGraceTimer > 0) {
        unit.routeGraceTimer -= dtSec;
      } else {
        unit.onRoute = false;
      }
    }
  }

  _getEffectiveSpeed(unit) {
    const base = unit.speed;
    return unit.onRoute ? base * (1 + ROUTE_SPEED_BONUS) : base;
  }

  _getEffectiveCooldownRecovery(unit) {
    return unit.onRoute ? (1 + ROUTE_COOLDOWN_BONUS) : 1;
  }

  // === ARMOR TIER DAMAGE ===
  _calcDamage(attackerType, targetType, baseDamage) {
    const atkTier = attackerType.attackTier || 1;
    const defTier = targetType.armorTier || 1;
    return Math.round(baseDamage * getDamageMultiplier(atkTier, defTier));
  }

  _canAttackTarget(attackerType, targetType) {
    const atkTier = attackerType.attackTier || 1;
    const defTier = targetType.armorTier || 1;
    return canAttack(atkTier, defTier);
  }

  _canAttackConstruction(attackerType, construction) {
    const atkTier = attackerType.attackTier || 1;
    const defTier = construction.type ? (construction.type.armorTier || 1) : 1;
    return canAttack(atkTier, defTier);
  }

  // === UNIT CREATION ===
  spawnUnit(playerId, unitTypeId, dropX, dropY, wallDir) {
    const player = this.players[playerId];
    if (!player) return { success: false, error: 'Invalid player' };
    const unitType = UNIT_TYPES[unitTypeId];
    if (!unitType) return { success: false, error: 'Invalid unit type' };
    if (player.money < unitType.cost) return { success: false, error: 'Not enough money' };
    player.money -= unitType.cost;

    if (unitType.category === 'construction') return this._placeConstruction(playerId, unitTypeId, dropX, dropY, wallDir);

    const count = unitType.spawnCount || 1;
    const isDefense = unitType.category === 'defense';

    // Defense units can only be placed in own territory
    if (isDefense) {
      const hex = HexGrid.pixelToAxial(dropX, dropY, HEX_SIZE);
      const key = `${hex.q},${hex.r}`;
      if (!player.territory.has(key)) {
        player.money += unitType.cost;
        return { success: false, error: 'Defense units must be placed in your territory' };
      }
    }

    const spawnPos = this._findSpawnPoint(playerId, dropX, dropY);

    if (count > 1) {
      const squadId = uuidv4();
      const squad = { id: squadId, playerId, originX: spawnPos.x, originY: spawnPos.y, units: [], inCombat: false, waypointPathId: null };
      const cols = Math.ceil(Math.sqrt(count));
      for (let i = 0; i < count; i++) {
        const row = Math.floor(i / cols), col = i % cols;
        const ox = (col - (cols - 1) / 2) * SQUAD_SPACING;
        const oy = (row - (Math.ceil(count / cols) - 1) / 2) * SQUAD_SPACING;
        const unit = this._createUnit(playerId, unitTypeId, { x: spawnPos.x + ox, y: spawnPos.y + oy }, isDefense, dropX, dropY);
        unit.squadId = squadId;
        squad.units.push(unit.id);
      }
      this.squads.set(squadId, squad);
      if (!isDefense) this._assignSquadToPath(squadId, playerId, dropX, dropY);
    } else {
      const unit = this._createUnit(playerId, unitTypeId, spawnPos, isDefense, dropX, dropY);
      if (!isDefense) this._assignUnitToPath(unit.id, playerId, dropX, dropY);
    }
    return { success: true, money: player.money };
  }

  _createUnit(playerId, unitTypeId, pos, isDefense, dropX, dropY) {
    const ut = UNIT_TYPES[unitTypeId];
    const scaledSize = (ut.size || 0.3) * UNIT_SIZE_SCALE;
    const baseRecog = ut.recognitionRange || (ut.range || 4);
    // Melee units: base recognition range. Ranged units: doubled range. Large Diamond: infinite.
    const isMelee = ut.combatType === 'melee';
    let finalRecog = isMelee ? baseRecog : baseRecog * 2;
    if (unitTypeId === 'LARGE_DIAMOND') finalRecog = 999; // infinite range sniper
    const unit = {
      id: uuidv4(), playerId, typeId: unitTypeId, type: ut,
      x: pos.x, y: pos.y, hp: ut.hp, maxHp: ut.hp,
      atk: ut.atk, speed: ut.speed, cooldown: ut.cooldown, currentCooldown: 0,
      size: scaledSize,
      state: isDefense ? 'moving_to_position' : 'moving',
      targetX: isDefense ? dropX : null, targetY: isDefense ? dropY : null,
      angle: 0, waypointPathId: null, currentWaypointIdx: 0,
      squadId: null, combatTargetId: null, dashState: null,
      isFixed: false, category: ut.category, combatType: ut.combatType,
      recognitionRange: finalRecog,
      range: unitTypeId === 'LARGE_DIAMOND' ? 999 : (ut.range ? ut.range * 2 : 0),
      shape: ut.shape, dashCooldownTimer: 0, meleeDefenseCooldown: 0, alive: true,
      // Route Momentum state
      onRoute: false, routeGraceTimer: 0
    };
    this.units.set(unit.id, unit);
    this.players[playerId].unitCount++;
    return unit;
  }

  _findSpawnPoint(playerId, dropX, dropY) {
    const player = this.players[playerId];
    let bestDist = HexGrid.pixelDistance(player.hqPosition.x, player.hqPosition.y, dropX, dropY);
    let bestPos = { x: player.hqPosition.x, y: player.hqPosition.y };
    for (const [, c] of this.constructions) {
      if (c.playerId === playerId && c.typeId === 'OUTPOST' && c.built) {
        const dist = HexGrid.pixelDistance(c.x, c.y, dropX, dropY);
        if (dist < bestDist) { bestDist = dist; bestPos = { x: c.x, y: c.y }; }
      }
    }
    return bestPos;
  }

  // === WAYPOINTS ===
  createWaypoint(playerId, points) {
    if (!points || points.length < 2) return { success: false };
    const player = this.players[playerId];
    const startPos = this._findSpawnPoint(playerId, points[0].x, points[0].y);
    const firstPt = points[0], lastPt = points[points.length - 1];
    const isLoop = points.length > 2 && HexGrid.pixelDistance(firstPt.x, firstPt.y, lastPt.x, lastPt.y) < 2;
    const wps = [{ x: startPos.x, y: startPos.y }, ...points];
    if (isLoop) wps.push({ x: startPos.x, y: startPos.y });
    const pathId = uuidv4();
    player.waypoints.push({ id: pathId, playerId, points: wps, isLoop, active: true });
    return { success: true, pathId };
  }

  deleteWaypoint(playerId, pathId) {
    const player = this.players[playerId];
    const idx = player.waypoints.findIndex(w => w.id === pathId);
    if (idx === -1) return { success: false };
    player.waypoints.splice(idx, 1);
    for (const [uid, unit] of this.units) {
      if (unit.playerId === playerId && unit.waypointPathId === pathId) {
        unit.waypointPathId = null; unit.state = 'idle';
        if (player.waypoints.length > 0) this._assignUnitToPath(uid, playerId, unit.x, unit.y);
      }
    }
    return { success: true };
  }

  _assignUnitToPath(unitId, playerId, nearX, nearY) {
    const player = this.players[playerId];
    const unit = this.units.get(unitId);
    if (!unit || player.waypoints.length === 0) return;
    let bestPath = null, bestDist = Infinity, bestSegIdx = 0;
    for (const path of player.waypoints) {
      for (let i = 0; i < path.points.length - 1; i++) {
        const a = path.points[i], b = path.points[i + 1];
        const d = this._pointToSegmentDist(nearX, nearY, a.x, a.y, b.x, b.y);
        if (d < bestDist) { bestDist = d; bestPath = path; bestSegIdx = i + 1; }
      }
    }
    if (bestPath) { unit.waypointPathId = bestPath.id; unit.currentWaypointIdx = bestSegIdx; unit.state = 'moving'; }
  }

  _assignSquadToPath(squadId, playerId, nearX, nearY) {
    const squad = this.squads.get(squadId);
    if (!squad) return;
    const player = this.players[playerId];
    if (player.waypoints.length === 0) return;
    let bestPath = null, bestDist = Infinity, bestSegIdx = 0;
    for (const path of player.waypoints) {
      for (let i = 0; i < path.points.length - 1; i++) {
        const a = path.points[i], b = path.points[i + 1];
        const d = this._pointToSegmentDist(nearX, nearY, a.x, a.y, b.x, b.y);
        if (d < bestDist) { bestDist = d; bestPath = path; bestSegIdx = i + 1; }
      }
    }
    if (bestPath) {
      squad.waypointPathId = bestPath.id;
      for (const uid of squad.units) {
        const u = this.units.get(uid);
        if (u) { u.waypointPathId = bestPath.id; u.currentWaypointIdx = bestSegIdx; u.state = 'moving'; }
      }
    }
  }

  // === CONSTRUCTION ===
  _placeConstruction(playerId, typeId, x, y, wallDir) {
    const ut = UNIT_TYPES[typeId];
    const player = this.players[playerId];
    const hex = HexGrid.pixelToAxial(x, y, HEX_SIZE);
    if (!player.territory.has(`${hex.q},${hex.r}`)) { player.money += ut.cost; return { success: false, error: 'Must place in your territory' }; }
    const dir = (typeId === 'WALL') ? (wallDir || 0) : 0;
    const tiles = this._getConstructionTiles(typeId, hex.q, hex.r, dir);
    const cid = uuidv4();
    this.constructions.set(cid, {
      id: cid, playerId, typeId, type: ut, x, y, q: hex.q, r: hex.r,
      hp: ut.hp, maxHp: ut.hp, built: false, buildProgress: 0, buildTime: ut.buildTime,
      capacity: ut.maxCapacity || 0, housed: 0, alive: true, tiles, wallDir: dir
    });
    return { success: true, constructionId: cid };
  }

  _getConstructionTiles(typeId, q, r, dir) {
    switch (typeId) {
      case 'OUTPOST': return [{ q, r }, { q: q+1, r }, { q, r: r+1 }, { q: q+1, r: r-1 }];
      case 'WALL':
        // 3 directions: 0=q-axis, 1=r-axis, 2=s-axis
        if (dir === 1) return [{ q, r }, { q, r: r+1 }, { q, r: r+2 }, { q, r: r+3 }];
        if (dir === 2) return [{ q, r }, { q: q+1, r: r-1 }, { q: q+2, r: r-2 }, { q: q+3, r: r-3 }];
        return [{ q, r }, { q: q+1, r }, { q: q+2, r }, { q: q+3, r }]; // dir 0
      case 'TOWER': return [{ q, r }, { q: q+1, r }, { q, r: r+1 }];
      default: return [{ q, r }];
    }
  }

  // Check if a position is blocked by a construction
  _isBlockedByConstruction(px, py, unitPlayerId) {
    for (const [, c] of this.constructions) {
      if (!c.alive || !c.built) continue;
      // Allied outposts are passable
      if (c.typeId === 'OUTPOST' && c.playerId === unitPlayerId) continue;
      // Check each tile
      for (const t of c.tiles) {
        const tp = HexGrid.axialToPixel(t.q, t.r, HEX_SIZE);
        if (HexGrid.pixelDistance(px, py, tp.x, tp.y) < 0.8) return c;
      }
    }
    // Enemy HQ acts as construction
    for (const pid of Object.keys(this.players)) {
      if (pid === unitPlayerId) continue;
      const p = this.players[pid];
      if (HexGrid.pixelDistance(px, py, p.hqPosition.x, p.hqPosition.y) < 1.2) {
        return { id: "hq_" + pid, playerId: pid, x: p.hqPosition.x, y: p.hqPosition.y, type: { armorTier: 3 }, category: "construction", isHQ: true };
      }
    }
    return null;
  }

  _updateConstructions(dt) {
    for (const [cid, c] of this.constructions) {
      if (!c.built && c.alive) { c.buildProgress += dt / 1000; if (c.buildProgress >= c.buildTime) { c.built = true; if (c.typeId === 'OUTPOST') this._expandTerritory(c.playerId, c.q, c.r, 3); } }
      if (c.hp <= 0) { c.alive = false; this.constructions.delete(cid); this.vfxEvents.push({ type: 'construction_destroyed', x: c.x, y: c.y }); }
    }
  }

  _expandTerritory(pid, cq, cr, radius) {
    const player = this.players[pid];
    for (let dq = -radius; dq <= radius; dq++) for (let dr = -radius; dr <= radius; dr++) {
      if (HexGrid.distance(0, 0, dq, dr) <= radius) {
        const tq = cq + dq, tr = cr + dr;
        if (this.grid.isValid(tq, tr)) { player.territory.add(`${tq},${tr}`); const tile = this.grid.getTile(tq, tr); if (tile) tile.territory = pid; }
      }
    }
  }

  _claimTile(unit) {
    const hex = HexGrid.pixelToAxial(unit.x, unit.y, HEX_SIZE);
    if (!this.grid.isValid(hex.q, hex.r)) return;
    const key = `${hex.q},${hex.r}`;
    const player = this.players[unit.playerId];
    if (!player) return;
    for (const [, enemy] of this.units) {
      if (enemy.playerId === unit.playerId || !enemy.alive) continue;
      const eHex = HexGrid.pixelToAxial(enemy.x, enemy.y, HEX_SIZE);
      if (eHex.q === hex.q && eHex.r === hex.r) return;
    }
    if (!player.territory.has(key)) {
      player.territory.add(key);
      const tile = this.grid.getTile(hex.q, hex.r);
      if (tile) tile.territory = unit.playerId;
      for (const pid of Object.keys(this.players)) if (pid !== unit.playerId) this.players[pid].territory.delete(key);
    }
  }

  // === UNIT UPDATES ===
  _updateUnits(dt) {
    const dtSec = dt / 1000;
    for (const [uid, unit] of this.units) {
      if (!unit.alive) continue;

      // Route Momentum update
      if (unit.category === 'attack') this._updateRouteMomentum(unit, dtSec);

      // Cooldown recovery (boosted by Route Momentum)
      const cdRate = this._getEffectiveCooldownRecovery(unit);
      if (unit.currentCooldown > 0) unit.currentCooldown -= dtSec * cdRate;
      if (unit.dashCooldownTimer > 0) unit.dashCooldownTimer -= dtSec * cdRate;
      if (unit.meleeDefenseCooldown > 0) unit.meleeDefenseCooldown -= dtSec;

      if (unit.dashState) { this._processDash(unit, dtSec); continue; }

      switch (unit.state) {
        case 'moving':
          this._moveAlongWaypoint(unit, dtSec);
          this._checkForEnemies(unit);
          if (unit.category === 'attack') this._claimTile(unit);
          break;
        case 'moving_to_position':
          this._moveToPosition(unit, dtSec);
          break;
        case 'combat':
          // Chase limit: if >4 tiles from path, abort chase
          if (unit.category === 'attack' && unit.waypointPathId) {
            const distToPath = this._getDistanceToPath(unit);
            if (distToPath > CHASE_MAX_DISTANCE) {
              unit.combatTargetId = null;
              unit.state = 'moving';
              break;
            }
          }
          // REGULAR_HEXAGON: keep moving along path while fighting (doesn't stop)
          if (unit.typeId === 'REGULAR_HEXAGON' && unit.waypointPathId) {
            this._moveAlongWaypoint(unit, dtSec);
          }
          this._processCombat(unit, dtSec);
          if (unit.category === 'attack') this._claimTile(unit);
          break;
        case 'idle':
          this._checkForEnemies(unit);
          if (unit.category === 'attack') this._claimTile(unit);
          break;
        case 'fixed':
          this._processFixedDefense(unit, dtSec);
          break;
      }
      if (unit.squadId && unit.alive) this._applySeparationForce(unit, dtSec);
    }

    for (const [uid, unit] of this.units) {
      if (!unit.alive || unit.hp <= 0) {
        unit.alive = false; this.units.delete(uid);
        if (unit.squadId) { const sq = this.squads.get(unit.squadId); if (sq) { sq.units = sq.units.filter(id => id !== uid); if (sq.units.length === 0) this.squads.delete(unit.squadId); } }
        this.vfxEvents.push({ type: 'unit_death', x: unit.x, y: unit.y, unitType: unit.typeId });
      }
    }
  }

  _applySeparationForce(unit, dtSec) {
    const minDist = SQUAD_SPACING * 0.6;
    for (const [oid, other] of this.units) {
      if (oid === unit.id || !other.alive || other.playerId !== unit.playerId) continue;
      const dx = unit.x - other.x, dy = unit.y - other.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < minDist && dist > 0.001) {
        const f = (minDist - dist) * 2 * dtSec;
        unit.x += (dx / dist) * f; unit.y += (dy / dist) * f;
      }
    }
  }

  _moveAlongWaypoint(unit, dtSec) {
    const player = this.players[unit.playerId];
    const path = player.waypoints.find(w => w.id === unit.waypointPathId);
    if (!path || !path.points.length) { unit.state = 'idle'; return; }
    const targetIdx = Math.min(unit.currentWaypointIdx, path.points.length - 1);
    const target = path.points[targetIdx];
    const dx = target.x - unit.x, dy = target.y - unit.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.2) {
      unit.currentWaypointIdx++;
      if (unit.currentWaypointIdx >= path.points.length) {
        if (path.isLoop) unit.currentWaypointIdx = 0; else { unit.state = 'idle'; return; }
      }
    } else {
      const speed = this._getEffectiveSpeed(unit) * dtSec;
      const nx = unit.x + (dx / dist) * speed, ny = unit.y + (dy / dist) * speed;
      // Check construction collision
      const blocked = this._isBlockedByConstruction(nx, ny, unit.playerId);
      if (blocked) {
        if (blocked.playerId !== unit.playerId) {
          unit.angle = Math.atan2(blocked.y - unit.y, blocked.x - unit.x);
          if (unit.currentCooldown <= 0) {
            let atk = unit.atk;
            if (unit.type?.targetOnlyConstruction) atk *= 5;
            const dmg = this._calcDamage(unit.type, blocked.type, atk);
            if (blocked.isHQ) {
              // Damage enemy HQ
              const ep = this.players[blocked.playerId];
              if (ep) { ep.hqHp -= dmg; if (ep.hqHp <= 0) { this.gameOver = true; this.winner = unit.playerId; } }
            } else {
              blocked.hp -= dmg;
            }
            unit.currentCooldown = unit.cooldown * 10;
            this.vfxEvents.push({ type: 'melee_hit', x: blocked.x, y: blocked.y, damage: dmg });
          }
        }
        return;
      }
      unit.x = nx; unit.y = ny;
      unit.angle = Math.atan2(dy, dx);
    }
  }

  _moveToPosition(unit, dtSec) {
    if (unit.targetX == null) return;
    const dx = unit.targetX - unit.x, dy = unit.targetY - unit.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.2) { unit.x = unit.targetX; unit.y = unit.targetY; unit.state = 'fixed'; unit.isFixed = true; return; }
    const speed = unit.speed * dtSec;
    unit.x += (dx / dist) * speed; unit.y += (dy / dist) * speed;
    unit.angle = Math.atan2(dy, dx);
  }

  _checkForEnemies(unit) {
    if (unit.type && unit.type.targetOnlyConstruction) return;
    const range = unit.recognitionRange || 8;
    let bestTarget = null, bestDist = Infinity;
    for (const [, enemy] of this.units) {
      if (enemy.playerId === unit.playerId || !enemy.alive) continue;
      if (enemy.category === 'construction') continue;
      // Armor tier: skip if can't attack
      if (!this._canAttackTarget(unit.type, enemy.type)) continue;
      const d = HexGrid.pixelDistance(unit.x, unit.y, enemy.x, enemy.y);
      if (d <= range && d < bestDist) { bestDist = d; bestTarget = enemy; }
    }
    if (bestTarget) {
      unit.combatTargetId = bestTarget.id; unit.state = 'combat';
      if (unit.type && unit.type.hasDash && unit.dashCooldownTimer <= 0) this._initiateDash(unit, bestTarget);
    }
  }

  _processCombat(unit, dtSec) {
    const target = this.units.get(unit.combatTargetId);
    if (!target || !target.alive || !this._canAttackTarget(unit.type, target.type)) {
      unit.combatTargetId = null;
      unit.state = unit.waypointPathId ? 'moving' : (unit.isFixed ? 'fixed' : 'idle');
      return;
    }
    const dist = HexGrid.pixelDistance(unit.x, unit.y, target.x, target.y);
    if (unit.combatType === 'ranged') {
      if (dist <= (unit.range || 6)) {
        if (unit.currentCooldown <= 0) { this._rangedAttack(unit, target); unit.currentCooldown = unit.cooldown; }
        unit.angle = Math.atan2(target.y - unit.y, target.x - unit.x);
      }
    } else {
      if (dist > unit.size * 2) {
        const dx = target.x - unit.x, dy = target.y - unit.y;
        const speed = this._getEffectiveSpeed(unit) * dtSec;
        unit.x += (dx / dist) * speed; unit.y += (dy / dist) * speed;
        unit.angle = Math.atan2(dy, dx);
      }
      if (dist <= unit.size + (target.size || 0.15) + 0.15) {
        if (unit.currentCooldown <= 0) {
          this._meleeAttack(unit, target);
          // 10x cooldown when melee attacking construction units
          const isTargetConstruction = target.category === 'construction' || target.type?.category === 'construction';
          unit.currentCooldown = isTargetConstruction ? unit.cooldown * 10 : unit.cooldown;
        }
      }
    }
    if (dist > (unit.recognitionRange || 8)) {
      unit.combatTargetId = null; unit.state = unit.waypointPathId ? 'moving' : (unit.isFixed ? 'fixed' : 'idle');
    }
  }

  _processFixedDefense(unit, dtSec) {
    const range = unit.range || 6;
    let bestTarget = this._selectTarget(unit, range);
    if (bestTarget && unit.currentCooldown <= 0) {
      unit.combatTargetId = bestTarget.id;
      unit.angle = Math.atan2(bestTarget.y - unit.y, bestTarget.x - unit.x);
      this._rangedAttack(unit, bestTarget); unit.currentCooldown = unit.cooldown;
    }
  }

  _selectTarget(unit, range) {
    const priorities = ATTACK_PRIORITY[unit.typeId] || [{ type: 'nearest' }];
    const candidates = [];
    for (const [, enemy] of this.units) {
      if (enemy.playerId === unit.playerId || !enemy.alive) continue;
      if (enemy.category === 'construction') continue;
      if (!this._canAttackTarget(unit.type, enemy.type)) continue; // armor tier filter
      const d = HexGrid.pixelDistance(unit.x, unit.y, enemy.x, enemy.y);
      if (d <= range) candidates.push({ unit: enemy, dist: d });
    }
    if (candidates.length === 0) return null;
    for (const rule of priorities) {
      let f = null;
      switch (rule.type) {
        case 'nearest': candidates.sort((a, b) => a.dist - b.dist); return candidates[0].unit;
        case 'lowest_hp': candidates.sort((a, b) => a.unit.hp - b.unit.hp); return candidates[0].unit;
        case 'highest_hp': candidates.sort((a, b) => b.unit.hp - a.unit.hp); return candidates[0].unit;
        case 'category': f = candidates.filter(c => c.unit.category === rule.value); if (f.length) return f.sort((a, b) => a.dist - b.dist)[0].unit; break;
        case 'shape': f = candidates.filter(c => { if (rule.value === 'hexagon') return c.unit.shape === 'hexagon' || c.unit.shape === 'elongated_hexagon'; return c.unit.shape && c.unit.shape.includes(rule.value); }); if (f.length) return f.sort((a, b) => a.dist - b.dist)[0].unit; break;
        case 'combatType': f = candidates.filter(c => c.unit.combatType === rule.value); if (f.length) return f.sort((a, b) => a.dist - b.dist)[0].unit; break;
        case 'attacking_ally': for (const c of candidates) { if (c.unit.combatTargetId) { const t = this.units.get(c.unit.combatTargetId); if (t && t.playerId === unit.playerId) return c.unit; } } break;
      }
    }
    candidates.sort((a, b) => a.dist - b.dist);
    return candidates[0].unit;
  }

  // === COMBAT ===
  _meleeAttack(attacker, target) {
    // Battering ram deals 5x damage to construction
    let baseAtk = attacker.atk;
    const isTargetConstruction = target.category === 'construction' || target.type?.category === 'construction';
    if (attacker.type?.targetOnlyConstruction && isTargetConstruction) baseAtk *= 5;
    const dmg = this._calcDamage(attacker.type, target.type, baseAtk);
    target.hp -= dmg;
    this.vfxEvents.push({ type: 'melee_hit', x: target.x, y: target.y, damage: dmg });
    if ((target.typeId === 'REGULAR_HEXAGON' || target.typeId === 'regular_hexagon') && target.meleeDefenseCooldown <= 0) { this._spawnMeleeDefense(target, attacker); target.meleeDefenseCooldown = 1.0; }
    if (target.hp > 0 && target.combatType === 'melee' && this._canAttackTarget(target.type, attacker.type)) {
      const cDmg = this._calcDamage(target.type, attacker.type, target.atk);
      attacker.hp -= cDmg;
      this.vfxEvents.push({ type: 'melee_hit', x: attacker.x, y: attacker.y, damage: cDmg });
    }
    if (target.hp <= 0) { target.alive = false; const k = this.players[attacker.playerId]; if (k && target.type) k.money += target.type.killReward || 0; }
    if (attacker.hp <= 0) { attacker.alive = false; const k = this.players[target.playerId]; if (k && attacker.type) k.money += attacker.type.killReward || 0; }
  }

  _rangedAttack(attacker, target) {
    if (attacker.type && attacker.type.attackMethod === 'projectile') {
      const dx = target.x - attacker.x, dy = target.y - attacker.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const pd = attacker.type.projectile;
      this.projectiles.push({
        id: uuidv4(), playerId: attacker.playerId, attackerType: attacker.type,
        x: attacker.x, y: attacker.y, vx: (dx / dist) * pd.speed, vy: (dy / dist) * pd.speed,
        speed: pd.speed, size: pd.size, damage: pd.onHitUnit.damage, projectileDef: pd,
        sourceTypeId: attacker.typeId, lifetime: 5, age: 0
      });
      this.vfxEvents.push({ type: 'projectile_fire', x: attacker.x, y: attacker.y, tx: target.x, ty: target.y });
    } else {
      const dmg = this._calcDamage(attacker.type, target.type, attacker.atk);
      target.hp -= dmg;
      this.vfxEvents.push({ type: 'raycast_hit', sx: attacker.x, sy: attacker.y, tx: target.x, ty: target.y, damage: dmg });
      if (target.hp <= 0) { target.alive = false; const k = this.players[attacker.playerId]; if (k && target.type) k.money += target.type.killReward || 0; }
    }
  }

  _spawnMeleeDefense(hexUnit, attacker) {
    const angle = Math.atan2(attacker.y - hexUnit.y, attacker.x - hexUnit.x);
    const d = hexUnit.size + 0.5;
    const def = this._createUnit(hexUnit.playerId, 'SMALL_EQUILATERAL', { x: hexUnit.x + Math.cos(angle) * d, y: hexUnit.y + Math.sin(angle) * d }, false, attacker.x, attacker.y);
    def.combatTargetId = attacker.id; def.state = 'combat';
  }

  // === DASH ===
  _initiateDash(unit, target) {
    const dx = target.x - unit.x, dy = target.y - unit.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    unit.dashState = { dirX: dx / dist, dirY: dy / dist, elapsed: 0, duration: 0.5, speed: 3, hitSet: new Set() };
    unit.dashCooldownTimer = unit.type.dashCooldown || 3;
    this.vfxEvents.push({ type: 'dash_start', x: unit.x, y: unit.y, unitId: unit.id, angle: Math.atan2(dy, dx) });
  }

  _processDash(unit, dtSec) {
    const dash = unit.dashState;
    dash.elapsed += dtSec;
    const mv = dash.speed * dtSec;
    unit.x += dash.dirX * mv; unit.y += dash.dirY * mv;
    unit.angle = Math.atan2(dash.dirY, dash.dirX);
    if (unit.category === 'attack') this._claimTile(unit);

    for (const [eid, enemy] of this.units) {
      if (enemy.playerId === unit.playerId || !enemy.alive) continue;
      if (dash.hitSet.has(eid)) continue;
      if (!this._canAttackTarget(unit.type, enemy.type)) continue;
      const d = HexGrid.pixelDistance(unit.x, unit.y, enemy.x, enemy.y);
      if (d < unit.size + (enemy.size || 0.15) + 0.2) {
        dash.hitSet.add(eid);
        const dmg = this._calcDamage(unit.type, enemy.type, unit.atk);
        enemy.hp -= dmg;
        this.vfxEvents.push({ type: 'dash_hit', x: enemy.x, y: enemy.y, damage: dmg });
        if (enemy.hp <= 0) { enemy.alive = false; const k = this.players[unit.playerId]; if (k && enemy.type) k.money += enemy.type.killReward || 0; }
      }
    }

    if (dash.elapsed >= dash.duration) {
      if (unit.typeId === 'LARGE_EQUILATERAL' && unit.type.dashShockwave) {
        const sw = unit.type.dashShockwave;
        for (const [, enemy] of this.units) {
          if (enemy.playerId === unit.playerId || !enemy.alive) continue;
          const d = HexGrid.pixelDistance(unit.x, unit.y, enemy.x, enemy.y);
          if (d <= sw.radius) { enemy.hp -= sw.damage; if (enemy.hp <= 0) { enemy.alive = false; const k = this.players[unit.playerId]; if (k && enemy.type) k.money += enemy.type.killReward || 0; } }
        }
        this.vfxEvents.push({ type: 'shockwave', x: unit.x, y: unit.y, radius: sw.radius });
      }
      unit.dashState = null; unit.state = unit.combatTargetId ? 'combat' : 'moving';
    }
  }

  // === PROJECTILES ===
  _updateProjectiles(dt) {
    const dtSec = dt / 1000;
    const rem = [];
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      p.x += p.vx * dtSec; p.y += p.vy * dtSec; p.age += dtSec;
      if (p.age > p.lifetime) { rem.push(i); continue; }
      let hit = false;
      for (const [, unit] of this.units) {
        if (unit.playerId === p.playerId || !unit.alive) continue;
        const d = HexGrid.pixelDistance(p.x, p.y, unit.x, unit.y);
        if (d < (unit.size || 0.15) + p.size) { this._projectileHit(p, unit); hit = true; break; }
      }
      if (!hit) for (const [, c] of this.constructions) {
        if (c.playerId === p.playerId || !c.alive || !c.built) continue;
        const d = HexGrid.pixelDistance(p.x, p.y, c.x, c.y);
        if (d < 1.0) { this._projectileHitConstruction(p, c); hit = true; break; }
      }
      if (hit) rem.push(i);
    }
    for (let i = rem.length - 1; i >= 0; i--) this.projectiles.splice(rem[i], 1);
  }

  _projectileHit(proj, target) {
    const def = proj.projectileDef;
    const atkType = proj.attackerType || { attackTier: ARMOR_TIER.LIGHT };
    const isHex = target.shape === 'hexagon' || target.shape === 'elongated_hexagon';
    const mult = getDamageMultiplier(atkType.attackTier || 1, target.type.armorTier || 1);

    // Determine base damage by target type
    const baseDmg = (isHex && def.onHitHexagon) ? def.onHitHexagon.damage : def.onHitUnit.damage;
    target.hp -= Math.round(baseDmg * mult);

    // AOE explosion: read from projectile top-level aoe field, triggers on ANY target
    const aoeDef = def.aoe;
    if (aoeDef) {
      for (const [, u] of this.units) {
        if (u.playerId === proj.playerId || !u.alive || u.id === target.id) continue;
        const d = HexGrid.pixelDistance(target.x, target.y, u.x, u.y);
        if (d <= aoeDef.radius) {
          const am = getDamageMultiplier(atkType.attackTier || 1, u.type.armorTier || 1);
          u.hp -= Math.round(aoeDef.damage * am);
          if (u.hp <= 0) u.alive = false;
        }
      }
      this.vfxEvents.push({ type: 'explosion', x: target.x, y: target.y, radius: aoeDef.radius, screenShake: aoeDef.screenShake || false });
    } else {
      this.vfxEvents.push({ type: 'projectile_hit_silent', x: target.x, y: target.y });
    }

    if (target.hp <= 0) { target.alive = false; const k = this.players[proj.playerId]; if (k && target.type) k.money += target.type.killReward || 0; }
  }

  _projectileHitConstruction(proj, construction) {
    const def = proj.projectileDef;
    const atkType = proj.attackerType || { attackTier: ARMOR_TIER.LIGHT };
    const mult = getDamageMultiplier(atkType.attackTier || 1, construction.type.armorTier || 1);
    const baseDmg = def.onHitConstruction ? def.onHitConstruction.damage : def.onHitUnit.damage;
    construction.hp -= Math.round(baseDmg * mult);
    this.vfxEvents.push({ type: 'construction_hit', x: construction.x, y: construction.y, damage: Math.round(baseDmg * mult) });
  }

  // === SQUADS ===
  _updateSquads() {
    for (const [sid, squad] of this.squads) {
      if (squad.units.length === 0) { this.squads.delete(sid); continue; }
      let combat = false;
      for (const uid of squad.units) { const u = this.units.get(uid); if (u && u.state === 'combat') { combat = true; break; } }
      squad.inCombat = combat;
      if (!combat) { const f = this.units.get(squad.units[0]); if (f) { squad.originX = f.x; squad.originY = f.y; } }
    }
  }

  // === WIN ===
  _checkWinConditions() {
    for (const pid of Object.keys(this.players)) {
      const p = this.players[pid];
      for (const [, unit] of this.units) {
        if (unit.playerId === pid || !unit.alive) continue;
        const d = HexGrid.pixelDistance(unit.x, unit.y, p.hqPosition.x, p.hqPosition.y);
        if (d < 1.5) {
          const dmg = this._calcDamage(unit.type, { armorTier: HQ_ARMOR_TIER }, unit.atk);
          p.hqHp -= dmg;
          if (p.hqHp <= 0) { this.gameOver = true; this.winner = unit.playerId; }
        }
      }
    }
    if (this.gameTime >= GAME_DURATION * 1000) {
      this.gameOver = true;
      const pids = Object.keys(this.players);
      const t0 = this.players[pids[0]].territory.size, t1 = this.players[pids[1]].territory.size;
      this.winner = t0 > t1 ? pids[0] : (t1 > t0 ? pids[1] : null);
    }
  }

  // === SNAPSHOT ===
  getSnapshot() {
    const units = [];
    for (const [, u] of this.units) {
      units.push({
        id: u.id, pid: u.playerId, t: u.typeId,
        x: Math.round(u.x * 100) / 100, y: Math.round(u.y * 100) / 100,
        hp: u.hp, mhp: u.maxHp,
        a: Math.round(u.angle * 100) / 100,
        s: u.state, ds: u.dashState ? 1 : 0,
        sh: u.shape, sz: u.size,
        onRoute: u.onRoute ? 1 : 0,
        atkT: u.type.attackTier || 0,
        armT: u.type.armorTier || 0
      });
    }
    const projectiles = this.projectiles.map(p => ({ id: p.id, x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, pid: p.playerId }));
    const constructions = [];
    for (const [, c] of this.constructions) {
      constructions.push({ id: c.id, pid: c.playerId, t: c.typeId, x: Math.round(c.x * 100) / 100, y: Math.round(c.y * 100) / 100, q: c.q, r: c.r, hp: c.hp, mhp: c.maxHp, built: c.built, bp: Math.round(c.buildProgress * 100) / 100, bt: c.buildTime, cap: c.capacity, housed: c.housed, tiles: c.tiles });
    }
    const players = {};
    for (const pid of Object.keys(this.players)) {
      const p = this.players[pid];
      players[pid] = { id: p.id, name: p.name, side: p.side, money: p.money, hqHp: p.hqHp, hqX: p.hqPosition.x, hqY: p.hqPosition.y, territory: Array.from(p.territory), waypointCount: p.waypoints.length, waypoints: p.waypoints.map(w => ({ id: w.id, points: w.points, isLoop: w.isLoop })) };
    }
    return { tick: this.tickCount, time: Math.floor(this.gameTime / 1000), maxTime: GAME_DURATION, units, projectiles, constructions, players, vfx: this.vfxEvents, gameOver: this.gameOver, winner: this.winner };
  }
}

module.exports = { GameEngine, TICK_RATE, TICK_INTERVAL, MAP_COLS, MAP_ROWS, HEX_SIZE };
