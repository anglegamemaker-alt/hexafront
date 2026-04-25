// HexGrid.js - HEXAFRONT.IO - Hex grid with flipped parallelogram
// r increases downward and shifts LEFT → bottom-left angle is acute
const SQRT3 = Math.sqrt(3);

class HexGrid {
  constructor(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.hexSize = 1;
    this.tiles = new Map();
    this._generate();
  }

  _generate() {
    for (let r = 0; r < this.rows; r++) {
      for (let q = 0; q < this.cols; q++) {
        const key = `${q},${r}`;
        this.tiles.set(key, { q, r, occupied: null, territory: null });
      }
    }
  }

  // Flipped: r shifts x NEGATIVELY (left) so bottom-left angle is acute
  static axialToPixel(q, r, size = 1) {
    const x = size * (SQRT3 * q - (SQRT3 / 2) * r);
    const y = size * (1.5 * r);
    return { x, y };
  }

  static pixelToAxial(x, y, size = 1) {
    const r = ((2 / 3) * y) / size;
    const q = ((SQRT3 / 3) * x + (1 / 3) * y) / size;
    return HexGrid.cubeRound(q, r);
  }

  static cubeRound(fq, fr) {
    const fs = -fq - fr;
    let rq = Math.round(fq);
    let rr = Math.round(fr);
    let rs = Math.round(fs);
    const dq = Math.abs(rq - fq);
    const dr = Math.abs(rr - fr);
    const ds = Math.abs(rs - fs);
    if (dq > dr && dq > ds) rq = -rr - rs;
    else if (dr > ds) rr = -rq - rs;
    return { q: rq, r: rr };
  }

  static distance(q1, r1, q2, r2) {
    const s1 = -q1 - r1;
    const s2 = -q2 - r2;
    return Math.max(Math.abs(q1 - q2), Math.abs(r1 - r2), Math.abs(s1 - s2));
  }

  static pixelDistance(x1, y1, x2, y2) {
    return Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2);
  }

  static neighbors(q, r) {
    return [
      { q: q + 1, r: r }, { q: q - 1, r: r },
      { q: q, r: r + 1 }, { q: q, r: r - 1 },
      { q: q + 1, r: r - 1 }, { q: q - 1, r: r + 1 }
    ];
  }

  getTile(q, r) { return this.tiles.get(`${q},${r}`); }
  isValid(q, r) { return q >= 0 && q < this.cols && r >= 0 && r < this.rows; }
}

module.exports = { HexGrid };
