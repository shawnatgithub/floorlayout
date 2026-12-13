// 场景、灯光、渲染循环（按需渲染）（开发文档 §5.4 / §10）
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { setLineResolution } from './geometry.js';

export class Stage {
  constructor(canvasHost) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.sortObjects = true;
    canvasHost.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const c0 = CONFIG.colors.background;
    this.scene.background = new THREE.Color(c0[0]);
    // 背景：上下轻微渐变（CSS 兜底同色，避免透明边）
    this.canvasHost = canvasHost;

    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, CONFIG.camera.near, CONFIG.camera.far);
    this.scene.add(this.camera);

    // 灯光：天光 + 跟随相机的平行光（§5.4）
    this.hemi = new THREE.HemisphereLight(0xfff8ef, 0xcfc8c0, 0.95);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.15);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this._dirty = true;
    this._tweens = [];
    this._clock = new THREE.Clock();
    this.halfH = 100;                 // 取景半高，fitCamera 后更新

    window.addEventListener('resize', () => this.resize());
    this.resize();

    const loop = () => {
      requestAnimationFrame(loop);
      const dt = Math.min(this._clock.getDelta(), 0.05) * 1000;
      if (this._stepTweens(dt)) this._dirty = true;
      if (this._dirty) {
        this._dirty = false;
        this.renderer.render(this.scene, this.camera);
        this.onRendered && this.onRendered();
      }
    };
    loop();
  }

  requestRender() { this._dirty = true; }

  resize() {
    const w = this.canvasHost.clientWidth || window.innerWidth;
    const h = this.canvasHost.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.viewH = 2 * this.halfH; this.viewW = 2 * this.halfH * (w / h);
    this.camera.left = -this.halfH * (w / h); this.camera.right = this.halfH * (w / h);
    this.camera.top = this.halfH; this.camera.bottom = -this.halfH;
    this.camera.updateProjectionMatrix();
    setLineResolution(w, h);
    this.requestRender();
  }

  // 取景半高：按“绕中轴最大半径 + 半竖向跨”留余量，保证任何方位不出画面
  fitCamera(modelRadius, zHalfMax) {
    this.halfH = Math.max(modelRadius, zHalfMax) * CONFIG.camera.margin;
    this.resize();
  }

  // 数值补间：{dur, ease, onUpdate(k), onDone}
  tween(opts) { this._tweens.push(Object.assign({ t: 0 }, opts)); this.requestRender(); }
  _stepTweens(dt) {
    if (!this._tweens.length) return false;
    let active = false;
    for (const tw of this._tweens) {
      tw.t += dt;
      const k = Math.min(tw.t / tw.dur, 1);
      const e = tw.ease ? tw.ease(k) : (k * (2 - k));   // easeOutQuad 默认
      tw.onUpdate && tw.onUpdate(e);
      if (k < 1) active = true; else tw.onDone && tw.onDone();
    }
    this._tweens = this._tweens.filter(tw => tw.t < tw.dur);
    return true;
  }

  followSun(azimuthRad) {
    // 平行光方位跟随相机，保证侧面始终有明暗差
    const R = 500;
    this.sun.position.set(R * Math.sin(azimuthRad), R * 0.9, R * Math.cos(azimuthRad));
    this.sun.target.position.set(0, 0, 0);
  }
}

export const easeInOut = k => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
