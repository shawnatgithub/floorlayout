// 射线拾取、悬停与选中状态机（开发文档 §7）
import * as THREE from 'three';

export class Picker {
  constructor(stage, opts) {
    this.stage = stage;
    this.getTargets = opts.getTargets;       // () => Mesh[]（可见、未虚影、未隐藏的店铺）
    this.onHover = opts.onHover;             // (zone|null, event) => void
    this.onPick = opts.onPick;               // (zone|null, event) => void  空白处为 null
    this.enabled = true;
    this.ray = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._hoverPending = null;

    const el = stage.renderer.domElement;
    el.addEventListener('pointermove', e => { this._hoverPending = e; });
    stage.onRendered = () => this._flushHover();   // 按需渲染节奏下每帧最多 1 次
  }

  _setNdc(e) {
    const r = this.stage.renderer.domElement.getBoundingClientRect();
    this._ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  _cast(e) {
    if (!this.enabled) return null;
    // 按需渲染下矩阵可能未随场景图更新，拾取前强制刷新（点击是低频操作）
    this.stage.scene.updateMatrixWorld(true);
    this.stage.camera.updateMatrixWorld(true);
    this._setNdc(e);
    this.ray.setFromCamera(this._ndc, this.stage.camera);
    const hits = this.ray.intersectObjects(this.getTargets(), false);
    return hits.length ? hits[0].object.userData.zone : null;
  }

  pick(e) { return this._cast(e); }   // 公开方法：双击判定用

  _flushHover() {
    if (this._hoverPending) {
      const e = this._hoverPending; this._hoverPending = null;
      const z = this._cast(e);
      this.onHover(z, e);
    }
  }

  tap(e) { this.onPick(this._cast(e), e); }
}
