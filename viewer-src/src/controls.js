// 中轴轨道控制器（开发文档 §6）：锁定中轴、禁止平移、俯仰限位、惯性、触控
import { CONFIG } from './config.js';
import { easeInOut } from './scene.js';

const d2r = d => d * Math.PI / 180;

export class PivotControls {
  constructor(stage, state, onTap, onDoubleTap) {
    this.stage = stage; this.state = state;
    this.onTap = onTap; this.onDoubleTap = onDoubleTap;
    this.vAz = 0; this.vEl = 0;             // 惯性速度（deg/frame）
    this._pointers = new Map();
    this._pinchDist = 0;

    const el = stage.renderer.domElement;
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', e => this._down(e));
    el.addEventListener('pointermove', e => this._move(e));
    el.addEventListener('pointerup', e => this._up(e));
    el.addEventListener('pointercancel', e => this._up(e));
    el.addEventListener('wheel', e => this._wheel(e), { passive: false });
    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('dblclick', e => { e.preventDefault(); this.onDoubleTap && this.onDoubleTap(e); });

    // 惯性 + 自动旋转的逐帧驱动
    const tick = () => {
      requestAnimationFrame(tick);
      let moved = false;
      if (this._pointers.size === 0 && (Math.abs(this.vAz) > 0.01 || Math.abs(this.vEl) > 0.01)) {
        state.azimuth -= this.vAz; state.elevation = this._clampEl(state.elevation + this.vEl);
        this.vAz *= CONFIG.camera.inertiaDecay; this.vEl *= CONFIG.camera.inertiaDecay;
        moved = true;
      }
      if (this.state.autoRotate && this._pointers.size === 0) {
        state.azimuth -= 0.08; moved = true;
      }
      if (moved) this.apply();
    };
    tick();
  }

  _clampEl(v) { return Math.min(CONFIG.camera.elMax, Math.max(CONFIG.camera.elMin, v)); }

  _down(e) {
    if (e.button === 2 || e.button === 1) return;      // 屏蔽右/中键（禁止平移）
    try { this.stage.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* 合成事件无活动指针 */ }
    this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this._pointers.size === 2) {
      const [a, b2] = [...this._pointers.values()];
      this._pinchDist = Math.hypot(a.x - b2.x, a.y - b2.y);
    }
    this.vAz = this.vEl = 0;
    this._moved = 0;
    this._downPos = { x: e.clientX, y: e.clientY };
  }

  _move(e) {
    const p = this._pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    this._moved = (this._moved || 0) + Math.abs(dx) + Math.abs(dy);
    if (this._pointers.size === 1) {
      this.state.azimuth -= dx * CONFIG.camera.rotateSpeed;
      this.state.elevation = this._clampEl(this.state.elevation + dy * CONFIG.camera.pitchSpeed);
      this.vAz = dx * CONFIG.camera.rotateSpeed; this.vEl = dy * CONFIG.camera.pitchSpeed;
      this.apply();
    } else if (this._pointers.size === 2) {
      const [a, b2] = [...this._pointers.values()];
      const d = Math.hypot(a.x - b2.x, a.y - b2.y);
      if (this._pinchDist > 0) this._zoomBy(d / this._pinchDist);
      this._pinchDist = d;
    }
  }

  _up(e) {
    const wasTap = this._pointers.size === 1 && (this._moved || 0) < CONFIG.pick.dragThresholdPx;
    this._pointers.delete(e.pointerId);
    if (this._pointers.size === 0 && this.state.inertia === false) { this.vAz = this.vEl = 0; }
    if (wasTap && e.button === 0) this.onTap && this.onTap(e);
  }

  _wheel(e) {
    e.preventDefault();
    this._zoomBy(Math.pow(1.1, -e.deltaY / 100));
  }
  _zoomBy(f) {
    this.state.zoom = Math.min(CONFIG.camera.zoomMax, Math.max(CONFIG.camera.zoomMin, this.state.zoom * f));
    this.apply();
  }

  // 预设视角：400 ms 平滑过渡（方位角走最短路径）
  flyTo({ azimuth, elevation, zoom }, dur = 400) {
    const s = this.state;
    let dAz = ((azimuth - s.azimuth) % 360 + 540) % 360 - 180;
    const a0 = s.azimuth, e0 = s.elevation, z0 = s.zoom;
    this.stage.tween({
      dur, ease: easeInOut,
      onUpdate: k => {
        s.azimuth = a0 + dAz * k;
        s.elevation = e0 + (elevation - e0) * k;
        s.zoom = z0 + (zoom - z0) * k;
        this.apply();
      },
    });
  }

  apply() {
    const s = this.state, cam = this.stage.camera;
    const az = d2r(s.azimuth), el = d2r(Math.min(s.elevation, CONFIG.camera.elMax));
    const R = CONFIG.camera.distance;
    cam.position.set(R * Math.cos(el) * Math.sin(az), s.targetY + R * Math.sin(el), R * Math.cos(el) * Math.cos(az));
    // 接近正俯视时切换水平 up，避免 lookAt 退化（§6.1）
    const t = Math.min(Math.max((s.elevation - 85) / (CONFIG.camera.elMax - 85), 0), 1);
    cam.up.set(t * -Math.sin(az), 1 - t, t * -Math.cos(az)).normalize();
    cam.lookAt(0, s.targetY, 0);
    cam.zoom = s.zoom; cam.updateProjectionMatrix();
    this.stage.followSun(az);
    this.stage.requestRender();
  }
}
