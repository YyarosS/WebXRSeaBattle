export class MatchSummary {
  constructor({
    winnerId = '',
    outcome,
    opponentNickname = '',
    localStats,
    durationSec = 0,
    startedAt = '',
    finishedAt = '',
  }) {
    this.winnerId = winnerId;
    this.outcome = outcome;
    this.opponentNickname = opponentNickname;
    this.localStats = localStats;
    this.durationSec = durationSec;
    this.startedAt = startedAt;
    this.finishedAt = finishedAt;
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
  }) {
    this.opponentNickname = opponentNickname;
    this.result = result;
    this.battleDate = battleDate;
    this.startedAt = startedAt;
    this.finishedAt = finishedAt;
    this.totalShots = totalShots;
    this.accuracyPercent = accuracyPercent;
  }
}
