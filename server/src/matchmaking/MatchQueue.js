// MatchQueue.js - MMR-based matchmaking (simplified, no Redis)
class MatchQueue {
  constructor() {
    this.queue = []; // [{ id, name, mmr, ws, joinedAt }]
    this.mmrRangeBase = 100;
    this.mmrRangeExpand = 50; // expand per second
    this.scanInterval = null;
  }

  start(onMatchFound) {
    this.onMatchFound = onMatchFound;
    this.scanInterval = setInterval(() => this.scan(), 500);
  }

  stop() {
    if (this.scanInterval) clearInterval(this.scanInterval);
  }

  join(player) {
    // Remove if already in queue
    this.queue = this.queue.filter(p => p.id !== player.id);
    player.joinedAt = Date.now();
    this.queue.push(player);
    return true;
  }

  leave(playerId) {
    this.queue = this.queue.filter(p => p.id !== playerId);
  }

  scan() {
    if (this.queue.length < 2) return;

    const now = Date.now();
    // Sort by MMR
    this.queue.sort((a, b) => a.mmr - b.mmr);

    for (let i = 0; i < this.queue.length - 1; i++) {
      const p1 = this.queue[i];
      const p2 = this.queue[i + 1];

      const waitTime1 = (now - p1.joinedAt) / 1000;
      const waitTime2 = (now - p2.joinedAt) / 1000;
      const maxWait = Math.max(waitTime1, waitTime2);
      const range = this.mmrRangeBase + this.mmrRangeExpand * maxWait;

      if (Math.abs(p1.mmr - p2.mmr) <= range) {
        // Match found!
        this.queue.splice(i, 2);
        if (this.onMatchFound) {
          this.onMatchFound(p1, p2);
        }
        return; // One match per scan
      }
    }
  }

  getQueueSize() {
    return this.queue.length;
  }

  // Elo MMR calculation
  static calculateMMRChange(winnerMMR, loserMMR, kFactor = 32) {
    const expectedWin = 1 / (1 + Math.pow(10, (loserMMR - winnerMMR) / 400));
    const expectedLose = 1 - expectedWin;
    return {
      winnerDelta: Math.round(kFactor * (1 - expectedWin)),
      loserDelta: Math.round(kFactor * (0 - expectedLose))
    };
  }
}

module.exports = { MatchQueue };
