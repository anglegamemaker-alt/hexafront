// Units.js - HEXAFRONT.IO v1.1 - Armor Tier & Route Identity Update
// Tier system: Light=1, Reinforced=2, Heavy=3

const ARMOR_TIER = { LIGHT: 1, REINFORCED: 2, HEAVY: 3 };

// Damage multiplier based on attack tier vs armor tier
function getDamageMultiplier(attackTier, armorTier) {
  const diff = armorTier - attackTier;
  if (diff <= 0) return 1.0;    // attack >= armor → 100%
  if (diff === 1) return 0.5;   // attack = armor-1 → 50%
  return 0.1;                   // attack <= armor-2 → 10%
}

// All units can attack all other units (no hard block)
function canAttack(attackTier, armorTier) {
  return true;
}

const UNIT_TYPES = {
  // === CIRCLE (ATTACK/MELEE) ===
  SMALL_CIRCLE: {
    id: 'small_circle', category: 'attack', combatType: 'melee',
    shape: 'circle', size: 0.3, hp: 1, atk: 1, speed: 1.0, cooldown: 1.0,
    spawnCount: 10, cost: 100, recognitionRange: 4,
    attackTier: ARMOR_TIER.LIGHT, armorTier: ARMOR_TIER.LIGHT,
    killReward: null, description: 'Light swarm unit'
  },
  LARGE_CIRCLE: {
    id: 'large_circle', category: 'attack', combatType: 'melee',
    shape: 'circle', size: 0.7, hp: 5, atk: 2, speed: 0.8, cooldown: 1.0,
    spawnCount: 3, cost: 200, recognitionRange: 4,
    attackTier: ARMOR_TIER.LIGHT, armorTier: ARMOR_TIER.REINFORCED,
    killReward: null, description: 'Reinforced tanker'
  },

  // === TRIANGLE (ATTACK/MELEE+DASH) ===
  SMALL_EQUILATERAL: {
    id: 'small_equilateral', category: 'attack', combatType: 'melee',
    shape: 'equilateral_triangle', size: 0.4, hp: 2, atk: 3, speed: 1.5, cooldown: 0.7,
    spawnCount: 3, cost: 250, recognitionRange: 4,
    hasDash: true, dashSpeed: 3, dashDuration: 0.5, dashCooldown: 3,
    attackTier: ARMOR_TIER.REINFORCED, armorTier: ARMOR_TIER.LIGHT,
    killReward: null, description: 'Reinforced assault glass cannon'
  },
  ISOSCELES_TRIANGLE: {
    id: 'isosceles_triangle', category: 'attack', combatType: 'melee',
    shape: 'isosceles_triangle', size: 0.6, shortSide: 0.4,
    hp: 2, atk: 4, speed: 2.0, cooldown: 0.5,
    spawnCount: 3, cost: 350, recognitionRange: 4,
    hasDash: true, dashSpeed: 3, dashDuration: 0.5, dashCooldown: 3,
    attackTier: ARMOR_TIER.REINFORCED, armorTier: ARMOR_TIER.LIGHT,
    killReward: null, description: 'Reinforced high-speed disruptor'
  },
  LARGE_EQUILATERAL: {
    id: 'large_equilateral', category: 'attack', combatType: 'melee',
    shape: 'equilateral_triangle', size: 0.7, hp: 7, atk: 3, speed: 1.0, cooldown: 1.0,
    spawnCount: 1, cost: 400, recognitionRange: 4,
    hasDash: true, dashSpeed: 3, dashDuration: 0.5, dashCooldown: 3,
    dashShockwave: { radius: 2, damage: 1 },
    attackTier: ARMOR_TIER.REINFORCED, armorTier: ARMOR_TIER.REINFORCED,
    killReward: null, description: 'Reinforced shock trooper'
  },

  // === SQUARE (DEFENSE/RANGED) ===
  SMALL_SQUARE: {
    id: 'small_square', category: 'defense', combatType: 'ranged',
    attackMethod: 'raycast', shape: 'square', size: 0.4,
    hp: 3, atk: 2, speed: 0.6, cooldown: 0.5,
    spawnCount: 3, cost: 200, range: 3,
    attackTier: ARMOR_TIER.LIGHT, armorTier: ARMOR_TIER.LIGHT,
    killReward: null, description: 'Light basic defense'
  },
  SMALL_DIAMOND: {
    id: 'small_diamond', category: 'defense', combatType: 'ranged',
    attackMethod: 'raycast', shape: 'diamond', size: 0.4,
    hp: 2, atk: 7, speed: 0.6, cooldown: 1.5,
    spawnCount: 3, cost: 300, range: 6,
    attackTier: ARMOR_TIER.HEAVY, armorTier: ARMOR_TIER.REINFORCED,
    killReward: null, description: 'Heavy sniper'
  },
  LARGE_SQUARE: {
    id: 'large_square', category: 'defense', combatType: 'ranged',
    attackMethod: 'raycast', shape: 'square', size: 1.0,
    hp: 8, atk: 2, speed: 0.4, cooldown: 0.3,
    spawnCount: 2, cost: 400, range: 3,
    attackTier: ARMOR_TIER.REINFORCED, armorTier: ARMOR_TIER.REINFORCED,
    killReward: null, description: 'Reinforced rapid turret'
  },
  LARGE_DIAMOND: {
    id: 'large_diamond', category: 'defense', combatType: 'ranged',
    attackMethod: 'raycast', shape: 'diamond', size: 1.0,
    hp: 5, atk: 30, speed: 0.4, cooldown: 3.0,
    spawnCount: 1, cost: 500, range: 6,
    attackTier: ARMOR_TIER.HEAVY, armorTier: ARMOR_TIER.REINFORCED,
    killReward: null, description: 'Heavy anti-armor'
  },
  LONG_RECTANGLE: {
    id: 'long_rectangle', category: 'defense', combatType: 'ranged',
    attackMethod: 'projectile', shape: 'rectangle',
    width: 0.6, height: 1.5, hp: 10, atk: 50, speed: 0.3, cooldown: 4.0,
    spawnCount: 1, cost: 800, range: 10,
    projectile: {
      speed: 5, size: 0.2,
      onHitUnit: { damage: 50 },
      onHitHexagon: { damage: 50, screenShake: true },
      onHitConstruction: { damage: 150 },
      aoe: { radius: 3, damage: 5, screenShake: true }
    },
    attackTier: ARMOR_TIER.HEAVY, armorTier: ARMOR_TIER.REINFORCED,
    killReward: null, description: 'Heavy siege cannon'
  },

  // === HEXAGON (ATTACK/SPECIAL) ===
  REGULAR_HEXAGON: {
    id: 'regular_hexagon', category: 'attack', combatType: 'ranged',
    attackMethod: 'projectile', shape: 'hexagon', size: 1.2,
    hp: 50, atk: 30, speed: 0.5, cooldown: 2.0,
    spawnCount: 1, cost: 800, range: 8, recognitionRange: 4,
    projectile: {
      speed: 4, size: 0.3,
      onHitUnit: { damage: 30 },
      onHitHexagon: { damage: 30 },
      onHitConstruction: { damage: 80 },
      aoe: { radius: 2, damage: 3, screenShake: false }
    },
    meleeDefense: { spawnUnit: 'SMALL_EQUILATERAL', cooldown: 1.0, spawnHP: 2, spawnATK: 3 },
    attackTier: ARMOR_TIER.HEAVY, armorTier: ARMOR_TIER.HEAVY,
    killReward: null, description: 'Heavy siege artillery'
  },
  BATTERING_RAM: {
    id: 'battering_ram', category: 'attack', combatType: 'melee',
    shape: 'elongated_hexagon', size: 1.0,
    hp: 100, atk: 100, speed: 0.6, cooldown: 1.0,
    spawnCount: 1, cost: 700, recognitionRange: 4,
    targetOnlyConstruction: true,
    attackTier: ARMOR_TIER.HEAVY, armorTier: ARMOR_TIER.HEAVY,
    killReward: null, description: 'Heavy battering ram'
  },

  // === CONSTRUCTION ===
  OUTPOST: {
    id: 'outpost', category: 'construction', shape: 'outpost',
    hp: 500, cost: 600, hexTiles: 4, buildTime: 5, passableByAlly: true,
    armorTier: ARMOR_TIER.REINFORCED,
    description: 'Reinforced spawn point'
  },
  WALL: {
    id: 'wall', category: 'construction', shape: 'wall',
    hp: 500, cost: 200, hexTiles: 4, buildTime: 3, passableByAlly: false,
    armorTier: ARMOR_TIER.HEAVY,
    description: 'Heavy barrier'
  },
  TOWER: {
    id: 'tower', category: 'construction', shape: 'tower',
    hp: 500, cost: 400, hexTiles: 3, buildTime: 5, maxCapacity: 5, passableByAlly: false,
    armorTier: ARMOR_TIER.REINFORCED,
    description: 'Reinforced defense structure'
  },

  // HQ (virtual, for armor tier reference)
  HQ: {
    id: 'hq', category: 'construction', shape: 'hq',
    hp: 1000, armorTier: ARMOR_TIER.HEAVY,
    description: 'Heavy headquarters'
  }
};

// Calculate kill rewards
for (const key of Object.keys(UNIT_TYPES)) {
  const u = UNIT_TYPES[key];
  if (u.cost && u.spawnCount) {
    u.killReward = Math.round((u.cost / u.spawnCount) * 0.75);
  } else if (u.cost && u.category === 'construction') {
    u.killReward = Math.round(u.cost * 0.75);
  }
}

const ATTACK_PRIORITY = {
  small_circle: [
    { type: 'lowest_hp' }, { type: 'nearest' }, { type: 'category', value: 'attack' }
  ],
  large_circle: [
    { type: 'attacking_ally' }, { type: 'nearest' }, { type: 'lowest_hp' }
  ],
  small_equilateral: [
    { type: 'category', value: 'defense' }, { type: 'shape', value: 'hexagon' }, { type: 'nearest' }
  ],
  isosceles_triangle: [
    { type: 'category', value: 'defense' }, { type: 'lowest_hp' }, { type: 'nearest' }
  ],
  large_equilateral: [
    { type: 'nearest' }, { type: 'highest_hp' }, { type: 'category', value: 'attack' }
  ],
  small_square: [
    { type: 'nearest' }, { type: 'lowest_hp' }, { type: 'combatType', value: 'melee' }
  ],
  small_diamond: [
    { type: 'shape', value: 'hexagon' }, { type: 'category_triangle' }, { type: 'nearest' }
  ],
  large_square: [
    { type: 'nearest' }, { type: 'lowest_hp' }, { type: 'category', value: 'attack' }
  ],
  large_diamond: [
    { type: 'shape', value: 'hexagon' }, { type: 'highest_hp' }, { type: 'nearest' }
  ],
  long_rectangle: [
    { type: 'category', value: 'construction' }, { type: 'shape', value: 'hexagon' }, { type: 'nearest' }
  ],
  regular_hexagon: [
    { type: 'category', value: 'construction' }, { type: 'shape', value: 'hexagon' }, { type: 'densest_area' }, { type: 'nearest' }
  ],
  battering_ram: [
    { type: 'path_construction' }, { type: 'nearest_construction' }
  ],
  tower: [
    { type: 'nearest' }, { type: 'combatType', value: 'melee' }, { type: 'lowest_hp' }
  ]
};

// Tier name helpers
const TIER_NAMES = { 1: 'Light', 2: 'Reinforced', 3: 'Heavy' };

module.exports = { UNIT_TYPES, ATTACK_PRIORITY, ARMOR_TIER, TIER_NAMES, getDamageMultiplier, canAttack };
