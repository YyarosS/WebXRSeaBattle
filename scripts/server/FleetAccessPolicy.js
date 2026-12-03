import { CellState } from '../game/enums.js';
import { PlayerStateView } from './PlayerStateView.js';

export class FleetAccessPolicy {
  canViewOwnShips(requesterId, ownerId) {
    return Boolean(requesterId) && requesterId === ownerId;
  }

  filterOpponentGrid(board) {
    return board.grid.map((row) =>
      row.map((cell) => (cell.state === CellState.SHIP ? CellState.EMPTY : cell.state)),
    );
  }

  buildPlayerView(engine, playerId, stateVersion = 0, lastShotResult = null) {
    const player = engine.getPlayer(playerId);
    if (!player) return null;

    const opponent = engine.getOpponent(playerId);
    const ownBoardGrid = player.ownBoard.grid.map((row) => row.map((cell) => cell.state));
    const trackingGrid = player.trackingBoard.grid.map((row) => row.map((cell) => cell.state));
    const ownShips = this.canViewOwnShips(playerId, player.id)
      ? player.ownBoard.ships.map((s) => s.toJSON())
      : [];
    const sunkOpponentShips = opponent
      ? opponent.ownBoard.ships.filter((s) => s.isSunk()).map((s) => s.toJSON())
      : [];

    return new PlayerStateView({
      phase: engine.phase,
      currentTurnPlayerId: engine.currentTurnPlayerId,
      selfReady: player.isReady,
      opponentReady: opponent ? opponent.isReady : false,
      opponentNickname: opponent ? opponent.nickname : '',
      ownBoardGrid,
      ownShips,
      sunkOpponentShips,
      trackingGrid,
      stateVersion,
      selfPlayerId: player.id,
      opponentJoined: Boolean(opponent),
      lastShotResult,
    });
  }
}
