// 入口：读 MALL_DATA、组装模块（开发文档 §3.2 / §5 / §6 / §7）
import * as THREE from 'three';
import { CONFIG, FLOOR_ORDER, floorIndex } from './config.js';
import { makeWorldTransform, buildSlab, buildShopMesh, buildShopBlock, buildSlabEdges, buildShopEdges, buildHighlightEdges } from './geometry.js';
import { Stage } from './scene.js';
import { PivotControls } from './controls.js';
import { Picker } from './picking.js';
import { UI, loadSettings, saveSettings } from './ui.js';
import { AlignMode } from './align-mode.js';

const data = window.MALL_DATA;
if (!data) throw new Error('MALL_DATA 未加载：请先运行 python tools/build_floors.py');

const saved = loadSettings();
const state = {
  azimuth: CONFIG.camera.azimuth, elevation: CONFIG.camera.elevation, zoom: 1,
  targetY: 10.8 * (saved.gapScale || CONFIG.floorGap.default),
  gapScale: saved.gapScale || CONFIG.floorGap.default,
  opacity: Object.assign({}, CONFIG.opacity, saved.opacity),
  floors: {}, focusFloor: null,
  showLabels: saved.showLabels !== undefined ? saved.showLabels : true,
  inertia: saved.inertia !== undefined ? saved.inertia : true,
  autoRotate: false,
};
for (const id of FLOOR_ORDER) state.floors[id] = { visible: saved.floors ? saved.floors[id] !== false : true };

const stage = new Stage(document.getElementById('view'));
const building = new THREE.Group();
building.position.set(-data.pivot[0], 0, -data.pivot[1]);
stage.scene.add(building);

// 按需渲染时同步楼层标签
const labelsLayer = document.getElementById('labels');

// ---------------- 楼层构建 ----------------
const floorViews = {};    // id -> {group, slab, slabEdges, shops[], shopEdges, floorData, highlight}
const allShops = [];      // {mesh, floorId}
let modelRadius = 0, zHalfMax = 0;

function buildFloorGroup(floorData, extra) {
  const align = floorData.align;
  const toWorld = makeWorldTransform(align, data.pivot, extra);
  const group = new THREE.Group();
  group.position.y = floorData.elevation * state.gapScale;

  const { mesh: slab, outlineW, holesW } = buildSlab(floorData, toWorld);
  const slabEdges = buildSlabEdges(outlineW, holesW);
  const shops = floorData.zones.map(z => buildShopMesh(z, toWorld));
  const shopEdges = buildShopEdges(shops);
  group.add(slab, slabEdges, ...shops, shopEdges);

  const idx = floorIndex(floorData.id);
  slab.renderOrder = idx * 10; slabEdges.renderOrder = idx * 10 + 2;
  shopEdges.renderOrder = idx * 10 + 2;
  for (const sh of shops) sh.renderOrder = idx * 10 + 1;

  // 选中高亮对象
  const block = buildShopBlock(floorData.zones[0], toWorld);   // 占位，选中时重建
  block.visible = false; group.add(block);
  const hl = buildHighlightEdges(floorData.zones[0], toWorld);
  group.add(hl);

  return { group, slab, slabEdges, shops, shopEdges, floorData, block, hl, toWorld, highlightFor: null };
}

for (const f of data.floors) {
  const view = buildFloorGroup(f, null);
  floorViews[f.id] = view;
  building.add(view.group);
  for (const z of f.zones) {
    allShops.push({ mesh: view.shops[f.zones.indexOf(z)], floorId: f.id, zone: z });
    for (const p of z.polygon) {
      const w = makeWorldTransform(f.align, data.pivot, null)(p);
      modelRadius = Math.max(modelRadius, Math.hypot(w[0] - data.pivot[0], w[1] - data.pivot[1]));
    }
  }
}
zHalfMax = ((22.2 + 5.4 - (-6)) / 2) * state.gapScale;
stage.fitCamera(modelRadius, zHalfMax);

// 楼层标签统一对齐：全部楼层的联合包络角点（取离中轴最远者），
// 使 B1–L5 的编号在同一竖列上，L1–L5 与 B1 的外缘对齐（需求方 v1.4 意见）
let labelAnchor = null;
{
  let uMinX = 1e9, uMinZ = 1e9, uMaxX = -1e9, uMaxZ = -1e9;
  for (const f of data.floors) {
    const tw = makeWorldTransform(f.align, data.pivot, null);
    for (const p of f.outline) {
      const w = tw(p);
      uMinX = Math.min(uMinX, w[0]); uMaxX = Math.max(uMaxX, w[0]);
      uMinZ = Math.min(uMinZ, w[1]); uMaxZ = Math.max(uMaxZ, w[1]);
    }
  }
  const corners = [[uMinX, uMinZ], [uMinX, uMaxZ], [uMaxX, uMinZ], [uMaxX, uMaxZ]];
  let best = null, bestD = -1;
  for (const c of corners) {
    const d = Math.hypot(c[0] - data.pivot[0], c[1] - data.pivot[1]);
    if (d > bestD) { bestD = d; best = c; }
  }
  // 沿“角点 − 中轴”方向再外移 6 m，让标签悬在楼层边缘外侧
  const ux = (best[0] - data.pivot[0]) / bestD, uz = (best[1] - data.pivot[1]) / bestD;
  labelAnchor = [best[0] + ux * 6 - data.pivot[0], best[1] + uz * 6 - data.pivot[1]];
}

// ---------------- 视觉状态体系（§5.3 / §7.2） ----------------
let hoverZone = null;
const selected = new Map();   // zone.id -> {mesh, floorId, zone, block, hl}

function setMatOpacity(mat, v) {
  const op = Math.min(Math.max(v, 0), 1);
  mat.transparent = op < 1; mat.opacity = op;
  mat.depthWrite = op >= 1;
  mat.needsUpdate = false;
}

function applyVisualState() {
  const s = state;
  s.targetY = 10.8 * s.gapScale;
  zHalfMax = ((22.2 + 5.4 - (-6)) / 2) * s.gapScale;
  for (const id of FLOOR_ORDER) {
    const v = floorViews[id]; if (!v) continue;
    const vis = s.floors[id].visible;
    const ghost = s.focusFloor && s.focusFloor !== id;
    v.group.visible = vis && !(alignMode.active && alignMode.floorId !== id && alignMode.refId !== id);
    if (!v.group.visible) continue;
    v.group.position.y = v.floorData.elevation * s.gapScale;

    const g = ghost ? CONFIG.colors.ghost : 1;
    const am = alignMode.active;
    const amK = am ? (alignMode.floorId === id || alignMode.refId === id ? 0.35 : 1) : 1;
    setMatOpacity(v.slab.material[0], s.opacity.slab * g * amK);
    setMatOpacity(v.slab.material[1], s.opacity.slab * g * amK);
    setMatOpacity(v.slabEdges.material, s.opacity.line * g);
    setMatOpacity(v.shopEdges.material, s.opacity.line * g);
    v.slabEdges.material.color.setHex(am ? (alignMode.floorId === id ? 0xFF00FF : 0x888888) : CONFIG.colors.edge);
    v.shopEdges.material.color.setHex(am ? (alignMode.floorId === id ? 0xFF00FF : 0x777777) : CONFIG.colors.shopEdge);
    for (const m of v.shops) {
      if (selected.has(m.userData.zone.id)) continue;   // 选中店铺由独立高亮体块呈现
      setMatOpacity(m.material, s.opacity.shop * g);
      let base = CONFIG.colors.shopFill;
      if (m.userData.zone === hoverZone) base = CONFIG.colors.hover;
      m.material.color.setHex(base);
    }
  }
  updateLabels();
  stage.requestRender();
}

function updateLabels() {
  labelsLayer.innerHTML = '';
  if (!state.showLabels || alignMode.active) return;
  const cam = stage.camera;
  cam.updateMatrixWorld(true);
  cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  const rect = stage.renderer.domElement.getBoundingClientRect();
  for (const id of FLOOR_ORDER) {
    const v = floorViews[id];
    if (!v.group.visible) continue;
    if (state.focusFloor && state.focusFloor !== id) continue;
    const wp = new THREE.Vector3(labelAnchor[0], v.group.position.y + 1, labelAnchor[1]);
    wp.project(cam);
    if (wp.z > 1) continue;
    const x = (wp.x * 0.5 + 0.5) * rect.width, y = (-wp.y * 0.5 + 0.5) * rect.height;
    labelsLayer.insertAdjacentHTML('beforeend',
      `<div class="flabel" style="left:${x}px;top:${y}px">${id}</div>`);
  }
}

// ---------------- 拾取 / 选中状态机（§7） ----------------
function targets() {
  if (alignMode.active) return [];
  const out = [];
  for (const id of FLOOR_ORDER) {
    if (state.focusFloor && state.focusFloor !== id) continue;
    const v = floorViews[id];
    if (!v.group.visible) continue;
    const ghost = state.focusFloor && state.focusFloor !== id;
    if (ghost) continue;
    out.push(...v.shops);
  }
  return out;
}

function selectZone(mesh, floorId) {
  const zone = mesh.userData.zone;
  if (selected.has(zone.id)) { updateCard(); return; }   // 已选中：单击不重复、不取消
  const v = floorViews[floorId];
  // 为该店铺建高亮体块与加粗描边（每个选中店铺独立一组）
  const block = buildShopBlock(zone, v.toWorld);
  const hl = buildHighlightEdges(zone, v.toWorld);
  v.group.add(block, hl);
  selected.set(zone.id, { mesh, floorId, zone, block, hl });
  mesh.visible = false;
  hl.visible = true;
  block.visible = true;
  const dur = CONFIG.selectAnimMs;
  stage.tween({ dur, onUpdate: k => { block.scale.y = Math.max(k * CONFIG.selectLift, 0.0001); } });
  updateCard();
  applyVisualState();
}

function deselectZone(zoneId) {
  const sel = selected.get(zoneId);
  if (!sel) return;
  sel.mesh.visible = true;
  sel.block.parent && sel.block.parent.remove(sel.block);
  sel.hl.parent && sel.hl.parent.remove(sel.hl);
  selected.delete(zoneId);
  updateCard();
  applyVisualState();
}

function clearSelection() {
  if (!selected.size) return;
  for (const id of [...selected.keys()]) deselectZone(id);
}

// 双击判定辅助：记录一次双击序列中“首击命中时该店铺是否已选中”
let clickSeq = { zoneId: null, wasSelected: false, t: 0 };

const picker = new Picker(stage, {
  getTargets: targets,
  onHover: (zone, e) => {
    if (zone !== hoverZone) {
      hoverZone = zone;
      stage.renderer.domElement.style.cursor = zone ? 'pointer' : 'default';
      applyVisualState();
    }
    ui.showTooltip(zone, e.clientX, e.clientY);
  },
  onPick: (zone, e) => {
    if (!zone) { clearSelection(); clickSeq = { zoneId: null, wasSelected: false, t: 0 }; return; }
    const rec = allShops.find(s => s.zone === zone);
    const now = performance.now();
    if (!(clickSeq.zoneId === zone.id && now - clickSeq.t < CONFIG.pick.dblMs)) {
      clickSeq = { zoneId: zone.id, wasSelected: selected.has(zone.id), t: now };
    }
    selectZone(rec.mesh, rec.floorId);
  },
});
// 双击：命中的店铺在首击前已选中 → 取消该店铺；命中未选中 → 选中；空白 → 清空
function onDblPick(e) {
  const zone = picker.pick(e);
  if (zone) {
    if (clickSeq.zoneId === zone.id && clickSeq.wasSelected) {
      deselectZone(zone.id);
    } else {
      const rec = allShops.find(s => s.zone === zone);
      selectZone(rec.mesh, rec.floorId);
    }
  } else {
    clearSelection();
  }
  clickSeq = { zoneId: null, wasSelected: false, t: 0 };
}
// 渲染后刷新楼层标签（相机变化时标签跟随）
{
  const prev = stage.onRendered;
  stage.onRendered = () => { prev && prev(); updateLabels(); };
}

// ---------------- 校准模式 ----------------
const alignMode = new AlignMode({
  data, state, stage,
  controls: null,          // 在 controls 创建后回填
  modelRadius,
  rebuildFloor: (floorId, delta) => {
    const v = floorViews[floorId];
    for (const [zid, sel] of [...selected]) if (sel.floorId === floorId) deselectZone(zid);
    const fresh = buildFloorGroup(v.floorData, delta);
    building.remove(v.group);
    floorViews[floorId] = fresh;
    building.add(fresh.group);
    for (let i = allShops.length - 1; i >= 0; i--)
      if (allShops[i].floorId === floorId) allShops.splice(i, 1);
    fresh.shops.forEach((m, i) => allShops.push({ mesh: m, floorId, zone: fresh.floorData.zones[i] }));
  },
  refreshScene: applyVisualState,
});

// ---------------- 相机控制 ----------------
const controls = new PivotControls(stage, state, e => picker.tap(e), e => onDblPick(e));
alignMode.app.controls = controls;
controls.apply();

// 多选信息卡：汇总已选店铺
function updateCard() {
  ui.showCard([...selected.values()].map(s => s.zone));
}

// ---------------- 视角联动：层距变化时保持取景 ----------------
function refit() {
  stage.fitCamera(modelRadius, ((22.2 + 5.4 - (-6)) / 2) * state.gapScale);
  controls.apply();
}

// ---------------- UI 动作 ----------------
const actions = {
  opacityChanged() { applyVisualState(); persist(); },
  gapChanged() { refit(); applyVisualState(); persist(); },
  labelsChanged() { applyVisualState(); persist(); },
  settingsChanged() { persist(); stage.requestRender(); },
  visibilityChanged() { ui.refreshFloors(); applyVisualState(); persist(); },
  toggleFocus(id) {
    state.focusFloor = state.focusFloor === id ? null : id;
    ui.refreshFloors(); applyVisualState();
  },
  viewPreset(name) {
    const cfg = CONFIG.camera;
    if (name === 'axo') controls.flyTo({ azimuth: 72, elevation: 32, zoom: state.zoom });
    else if (name === 'top') controls.flyTo({ azimuth: state.azimuth, elevation: 89.9, zoom: state.zoom });
    else { controls.flyTo({ azimuth: cfg.azimuth, elevation: cfg.elevation, zoom: 1 }); }
  },
  clearSelection() { clearSelection(); },
  searchPick(zone) {
    const floorId = zone.id.split('-')[0];
    state.floors[floorId].visible = true;
    state.focusFloor = floorId;
    ui.refreshFloors();
    // 视角转向店铺一侧：使 pivot→店铺方向朝向观察者
    const f = data.floors.find(f => f.id === floorId);
    let cx = 0, cy = 0; for (const p of zone.polygon) { cx += p[0]; cy += p[1]; }
    cx /= zone.polygon.length; cy /= zone.polygon.length;
    const w = makeWorldTransform(f.align, data.pivot, null)([cx, cy]);
    const dx = w[0] - data.pivot[0], dy = w[1] - data.pivot[1];
    const az = Math.atan2(dx, dy) * 180 / Math.PI;
    controls.flyTo({ azimuth: az, elevation: Math.max(state.elevation, 25), zoom: Math.max(state.zoom, 1.6) }, 500);
    // 选中
    const rec = allShops.find(s => s.zone === zone);
    if (rec) selectZone(rec.mesh, floorId);
    applyVisualState();
  },
  exportPng() {
    const r = stage.renderer;
    const w = r.domElement.clientWidth, h = r.domElement.clientHeight;
    const pr = Math.min(devicePixelRatio, 2);
    r.setPixelRatio(pr * 2); r.setSize(w, h, false);
    stage.requestRender();
    r.render(stage.scene, stage.camera);
    const url = r.domElement.toDataURL('image/png');
    r.setPixelRatio(pr); r.setSize(w, h, false); stage.requestRender();
    const a = document.createElement('a');
    a.href = url; a.download = 'tod-mall.png';
    document.body.appendChild(a); a.click(); a.remove();
  },
  toggleAlign() { alignMode.toggle(); },
};
const ui = new UI({ state, data }, actions);
ui.refreshFloors();

// 校准模式拖拽：拦截 pointermove 中落在校准层上的拖动
{
  const el = stage.renderer.domElement;
  let dragging = false, last = null;
  el.addEventListener('pointerdown', e => {
    if (!alignMode.active) return;
    dragging = true; last = { x: e.clientX, y: e.clientY };
  });
  window.addEventListener('pointermove', e => {
    if (!dragging || !alignMode.active) return;
    alignMode.dragBy(e.clientX - last.x, e.clientY - last.y);
    last = { x: e.clientX, y: e.clientY };
  });
  window.addEventListener('pointerup', () => { dragging = false; });
}

function persist() {
  saveSettings({
    opacity: state.opacity, gapScale: state.gapScale,
    floors: Object.fromEntries(FLOOR_ORDER.map(id => [id, state.floors[id].visible])),
    inertia: state.inertia, showLabels: state.showLabels,
  });
}

window.addEventListener('keydown', e => {
  if (e.key === 'Escape') clearSelection();
  if (e.key === 'PageUp' || e.key === 'PageDown') {   // P1：聚焦楼层切换
    const i = state.focusFloor ? FLOOR_ORDER.indexOf(state.focusFloor) : (e.key === 'PageUp' ? 1 : -1);
    const n = FLOOR_ORDER.length;
    const ni = e.key === 'PageUp' ? (i - 1 + n) % n : (i + 1) % n;
    state.focusFloor = FLOOR_ORDER[ni];
    ui.refreshFloors(); applyVisualState();
    e.preventDefault();
  }
});

applyVisualState();

// 调试句柄（控制台可用；不影响交付功能）
function projectZone(zoneId) {
  const rec = allShops.find(s => s.zone.id === zoneId);
  if (!rec) return null;
  const f = data.floors.find(f => f.id === rec.floorId);
  let cx = 0, cy = 0;
  for (const p of rec.zone.polygon) { cx += p[0]; cy += p[1]; }
  cx /= rec.zone.polygon.length; cy /= rec.zone.polygon.length;
  const w = makeWorldTransform(f.align, data.pivot, null)([cx, cy]);
  const v = new THREE.Vector3(w[0] - data.pivot[0], f.elevation * state.gapScale + 0.05, w[1] - data.pivot[1]);
  const cam = stage.camera;
  cam.updateMatrixWorld(true);
  cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  v.project(cam);
  const r = stage.renderer.domElement.getBoundingClientRect();
  return { x: (v.x * 0.5 + 0.5) * r.width + r.left, y: (-v.y * 0.5 + 0.5) * r.height + r.top };
}
window.__app = { state, stage, floorViews, actions, alignMode, data, clearSelection, controls, picker, projectZone, selectZoneById(id) { const r = allShops.find(s => s.zone.id === id); if (r) selectZone(r.mesh, r.floorId); } };
