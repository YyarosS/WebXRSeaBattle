export class MatchSummary {
  constructor({
    winnerId = '',
    outcome,
    opponentNickname = '',
    localStats = {},
    durationSec = 0,
    startedAt = '',
    finishedAt = '',
  } = {}) {
    this.winnerId = winnerId;
    this.outcome = outcome;
    this.opponentNickname = String(opponentNickname ?? '').slice(0, 64);
    this.localStats = localStats;
    this.durationSec = Number.isFinite(Number(durationSec)) ? Math.max(0, Number(durationSec)) : 0;
    this.startedAt = String(startedAt ?? '');
    this.finishedAt = String(finishedAt ?? '');
  }
}

export class BattleHistoryRecord {
  constructor({
    opponentNickname = '',
    result,
    battleDate = '',
    startedAt = '',
    finishedAt = '',
    totalShots = 0,
    accuracyPercent = 0,
  } = {}) {
    const shots = Number(totalShots);
    const acc = Number(accuracyPercent);
    this.opponentNickname = String(opponentNickname ?? '').slice(0, 64);
    this.result = result;
    this.battleDate = String(battleDate ?? '').slice(0, 32);
    this.startedAt = String(startedAt ?? '').slice(0, 32);
    this.finishedAt = String(finishedAt ?? '').slice(0, 32);
    this.totalShots = Number.isFinite(shots) && shots >= 0 ? Math.round(shots) : 0;
    this.accuracyPercent = Number.isFinite(acc) ? Math.max(0, Math.min(100, Math.round(acc))) : 0;
  }
}
