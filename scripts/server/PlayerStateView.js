export class PlayerStateView {
  constructor({
    phase,
    currentTurnPlayerId = '',
    selfReady = false,
    opponentReady = false,
    opponentNickname = '',
    ownBoardGrid = [],
    ownShips = [],
    sunkOpponentShips = [],
    trackingGrid = [],
    stateVersion = 0,
    selfPlayerId = '',
    opponentJoined = false,
    lastShotResult = null,
  } = {}) {
    this.phase = phase;
    this.currentTurnPlayerId = currentTurnPlayerId;
    this.selfReady = Boolean(selfReady);
    this.opponentReady = Boolean(opponentReady);
    this.opponentNickname = opponentNickname;
    this.ownBoardGrid = ownBoardGrid;
    this.ownShips = ownShips;
    this.sunkOpponentShips = sunkOpponentShips;
    this.trackingGrid = trackingGrid;
    this.stateVersion = stateVersion;
    this.selfPlayerId = selfPlayerId;
    this.opponentJoined = Boolean(opponentJoined);
    this.lastShotResult = lastShotResult;
  }
}
