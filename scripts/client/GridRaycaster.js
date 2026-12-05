import { Coordinate } from '../game/Coordinate.js';

export class GridRaycaster {
  constructor(THREE = null) {
    this.THREE = THREE;
    this.raycaster = THREE ? new THREE.Raycaster() : null;
    this.pointer = THREE ? new THREE.Vector2() : { x: 0, y: 0 };
  }

  pickCell(x, y, camera, grid, viewportRect = null) {
    if (!this.raycaster || !camera || !grid) return null;

    if (viewportRect) {
      if (!viewportRect.width || !viewportRect.height || viewportRect.width <= 0 || viewportRect.height <= 0) {
        return null;
      }
      this.pointer.x = ((x - viewportRect.left) / viewportRect.width) * 2 - 1;
      this.pointer.y = -((y - viewportRect.top) / viewportRect.height) * 2 + 1;
    } else {
      this.pointer.x = x;
      this.pointer.y = y;
    }

    this.raycaster.setFromCamera(this.pointer, camera);
    const targets = Array.isArray(grid) ? grid : [grid];
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;

    const data = hits[0].object.userData;
    if (typeof data?.x === 'number' && typeof data?.y === 'number') {
      return new Coordinate(data.x, data.y);
    }
    return null;
  }
}
