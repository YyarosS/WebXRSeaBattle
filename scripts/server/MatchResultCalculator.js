import { BattleOutcome } from './enums.js';
import { MatchSummary, BattleHistoryRecord } from './MatchSummary.js';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDateIso(date) {
  const d = date instanceof Date ? date : new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatTimeHms(date) {
  const d = date instanceof Date ? date : new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export class MatchResultCalculator {
  formatDuration(start, end) {
    if (!start || !end) return 0;
    return Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
  }

  _resolveOutcome(winnerId, playerId) {
    if (!winnerId) return BattleOutcome.DRAW;
    return winnerId === playerId ? BattleOutcome.WIN : BattleOutcome.LOSS;
  }

  buildSummary(engine, playerId) {
    const player = engine.getPlayer(playerId);
    const opponent = engine.getOpponent(playerId);
    const start = engine.startedAt || new Date();
    const end = engine.finishedAt || new Date();

    return new MatchSummary({
      winnerId: engine.winnerId || '',
      outcome: this._resolveOutcome(engine.winnerId, playerId),
      opponentNickname: opponent ? opponent.nickname : 'Соперник',
      localStats: player ? { ...player.stats } : {},
      durationSec: this.formatDuration(start, end),
      startedAt: formatTimeHms(start),
      finishedAt: formatTimeHms(end),
    });
  }

  buildHistoryRecord(engine, playerId) {
    const player = engine.getPlayer(playerId);
    const opponent = engine.getOpponent(playerId);
    const start = engine.startedAt || new Date();
    const end = engine.finishedAt || new Date();

    return new BattleHistoryRecord({
      opponentNickname: opponent ? opponent.nickname : 'Соперник',
      result: this._resolveOutcome(engine.winnerId, playerId),
      battleDate: formatDateIso(start),
      startedAt: formatTimeHms(start),
      finishedAt: formatTimeHms(end),
      totalShots: player ? player.stats.totalShots : 0,
      accuracyPercent: player ? player.stats.accuracyPercent : 0,
    });
  }
}
