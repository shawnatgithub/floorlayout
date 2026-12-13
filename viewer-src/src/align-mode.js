// 对齐校准模式（开发文档 §9）：俯视叠加、键盘/拖拽/数值微调、导出 align.json
import * as THREE from 'three';
import { buildWorldPolyline, buildCircle, makeWorldTransform } from './geometry.js';

export class AlignMode {
  constructor(app) {
    this.app = app;                       // {data, state, rebuildFloor(floorId, extra), stage, controls}
    this.active = false;
    this.floorId = null; this.refId = null;
    this.delta = { dx: 0, dy: 0, rot: 0 };
    this.overlay = null;
    this._buildDom();
    window.addEventListener('keydown', e => this._keys(e));
  }

  _buildDom() {
    this.dom = document.createElement('div');
    this.dom.id = 'alignbar';
    this.dom.style.display = 'none';
    this.dom.innerHTML = `
      <b>校准模式</b>
      <label>待校准层 <select id="alFloor"></select></label>
      <label>参考层 <select id="alRef"></select></label>
      <label>dx <input id="alDx" type="number" step="0.1" value="0"></label>
      <label>dy <input id="alDy" type="number" step="0.1" value="0"></label>
      <label>rot° <input id="alRot" type="number" step="0.05" value="0"></label>
      <span class="hint">方向键平移 0.1 m（Shift ×10）· Q/E 旋转 · 拖拽平移</span>
      <button id="alExport">导出 align.json</button>
      <button id="alExit">退出</button>`;
    document.body.appendChild(this.dom);
    const A = this.app;
    const floorSel = this.dom.querySelector('#alFloor'), refSel = this.dom.querySelector('#alRef');
    for (const f of A.data.floors) {
      floorSel.insertAdjacentHTML('beforeend', `<option value="${f.id}">${f.id}</option>`);
      if (f.id !== 'L1') refSel.insertAdjacentHTML('beforeend', `<option value="${f.id}">${f.id}</option>`);
    }
    floorSel.addEventListener('change', () => this.start(floorSel.value, refSel.value));
    refSel.addEventListener('change', () => this.start(floorSel.value, refSel.value));
    for (const k of ['Dx', 'Dy', 'Rot']) {
      this.dom.querySelector('#al' + k).addEventListener('change', () => this._readInputs());
    }
    this.dom.querySelector('#alExport').addEventListener('click', () => this.exportJson());
    this.dom.querySelector('#alExit').addEventListener('click', () => this.stop());
  }

  toggle() { this.active ? this.stop() : this.start(this.floorId || 'B1', this.refId || 'L3'); }

  start(floorId, refId) {
    if (!this.active) {
      this.active = true;
      this.dom.style.display = 'flex';
      this._prevState = { focusFloor: this.app.state.focusFloor };
    }
    this.floorId = floorId; this.refId = refId || 'L1';
    this.dom.querySelector('#alFloor').value = floorId;
    this.dom.querySelector('#alRef').value = this.refId;
    // 初始值：candidates（未对齐楼层预填）→ 否则 0
    const cand = this.app.data.candidates && this.app.data.candidates[floorId];
    this.delta = cand ? { dx: cand.dx || 0, dy: cand.dy || 0, rot: cand.rot || 0 } : { dx: 0, dy: 0, rot: 0 };
    this.app.state.focusFloor = null;                    // 校准模式接管显隐
    this._syncInputs(); this._apply();
    // 相机 → 俯视
    this.app.controls.flyTo({ azimuth: this.app.state.azimuth, elevation: 89.9, zoom: this._planZoom() }, 500);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.dom.style.display = 'none';
    this.app.state.focusFloor = this._prevState.focusFloor;
    this.delta = { dx: 0, dy: 0, rot: 0 };
    this._apply();
    this.app.refreshScene && this.app.refreshScene();
  }

  _planZoom() {
    const r = this.app.modelRadius || 160;
    return Math.min(8, Math.max(0.3, (this.app.stage.halfH || 200) / (r * 1.05)));
  }

  _syncInputs() {
    this.dom.querySelector('#alDx').value = this.delta.dx.toFixed(2);
    this.dom.querySelector('#alDy').value = this.delta.dy.toFixed(2);
    this.dom.querySelector('#alRot').value = this.delta.rot.toFixed(2);
  }
  _readInputs() {
    this.delta.dx = parseFloat(this.dom.querySelector('#alDx').value) || 0;
    this.delta.dy = parseFloat(this.dom.querySelector('#alDy').value) || 0;
    this.delta.rot = parseFloat(this.dom.querySelector('#alRot').value) || 0;
    this._apply();
  }

  _keys(e) {
    if (!this.active) return;
    const step = e.shiftKey ? 10 : 1;      // 0.1 m 基础步长，Shift → 1 m
    const rstep = e.shiftKey ? 0.5 : 0.05; // 旋转步长
    let used = true;
    if (e.key === 'ArrowLeft') this.delta.dx -= 0.1 * step;
    else if (e.key === 'ArrowRight') this.delta.dx += 0.1 * step;
    else if (e.key === 'ArrowUp') this.delta.dy -= 0.1 * step;
    else if (e.key === 'ArrowDown') this.delta.dy += 0.1 * step;
    else if (e.key === 'q' || e.key === 'Q') this.delta.rot += rstep;
    else if (e.key === 'e' || e.key === 'E') this.delta.rot -= rstep;
    else used = false;
    if (used) { e.preventDefault(); this._syncInputs(); this._apply(); }
  }

  // 校准层的拖拽平移（世界平面）；由 main 在 pointermove 时调用（已判定落在该层上）
  dragBy(dxPx, dyPx) {
    if (!this.active) return;
    const st = this.app.stage;
    const pxPerUnit = st.renderer.domElement.clientHeight / (2 * st.halfH / st.camera.zoom);
    this.delta.dx += dxPx / pxPerUnit;
    this.delta.dy += dyPx / pxPerUnit;
    this._syncInputs(); this._apply();
  }

  _apply() {
    this.app.rebuildFloor(this.floorId, this.delta);
    this._overlay();
    this.app.refreshScene();
  }

  _overlay() {
    const A = this.app;
    if (this.overlay) { this.overlay.parent && this.overlay.parent.remove(this.overlay); this.overlay = null; }
    const g = new THREE.Group();
    const y = 2.2 * (A.state.gapScale || 6);     // 放在 L5 顶之上，俯视不被楼板遮住
    const data = A.data;
    if (this.floorId === 'B1' && data.baseline)
      g.add(buildWorldPolyline(data.baseline.polygon_world, y, 0x888888, true));
    if (this.floorId === 'B1') {
      for (const f of data.features.filter(f => f.type === 'escalator' && f.span_floors.includes('B1')))
        g.add(buildWorldPolyline(f.polygon_world, y + 0.5, 0x2266cc, false));
    }
    if (this.floorId === 'L5') {
      const esc = data.features.find(f => f.id === 'escalator-SouthEscalator_L4L5');
      if (esc) g.add(buildWorldPolyline(esc.polygon_world, y + 0.5, 0x2266cc, false));
      const al = data.floors.find(f => f.id === 'L5').align;
      if (al && al.circle_ref) g.add(buildCircle(al.circle_ref.center, al.circle_ref.r, y + 1, 0xcc2222));
    }
    this.overlay = g;
    A.stage.scene.add(g);
  }

  // 组合最终对齐参数：t' = R_e·(t − c) + c + (dx,dy)，rot' = rot + e.rot（绕中轴）
  composedAlign() {
    const A = this.app;
    const a = A.data.floors.find(f => f.id === this.floorId).align;
    const c = A.data.pivot, e = this.delta;
    const er = e.rot * Math.PI / 180, cr = Math.cos(er), sr = Math.sin(er);
    const tx = a.dx - c[0], ty = a.dy - c[1];
    return {
      dx: +(cr * tx - sr * ty + c[0] + e.dx).toFixed(3),
      dy: +(sr * tx + cr * ty + c[1] + e.dy).toFixed(3),
      rot: +((a.rot || 0) + e.rot).toFixed(3),
      scale: 1,
    };
  }

  exportJson() {
    const out = {};
    out[this.floorId] = Object.assign({ method: 'manual' }, this.composedAlign());
    const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'align.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
}
