// UI：左侧面板（楼层 / 透明度 / 视图）、信息卡、提示框、搜索（开发文档 §8）
import { CONFIG, FLOOR_ORDER } from './config.js';

const LS_KEY = 'tod-mall-viewer-v1';

export function loadSettings() {
  try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { return {}; }
}
export function saveSettings(s) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch { /* file:// 下通常可用 */ }
}

export class UI {
  constructor(app, actions) {
    this.app = app; this.actions = actions;
    this.root = document.getElementById('panel');
    this._build();
    this.tooltip = document.getElementById('tooltip');
    this.card = document.getElementById('infocard');
  }

  _build() {
    const s = this.app.state;
    const floorsHtml = FLOOR_ORDER.map(id => {
      const vis = s.floors[id].visible ? 'checked' : '';
      return `<div class="floor-row" data-floor="${id}">
        <label><input type="checkbox" class="fvis" ${vis}> <span class="fname">${id}</span></label>
        <button class="ffocus" title="聚焦该层">◎</button>
      </div>`;
    }).join('');
    this.root.innerHTML = `
      <h1>四川师大站 TOD</h1>
      <div class="sec">楼层</div>
      ${floorsHtml}
      <div class="sec">显示</div>
      <div class="slider-row"><span>楼板</span><input type="range" id="opSlab" min="0" max="100" value="${s.opacity.slab * 100}"><b id="opSlabV">${Math.round(s.opacity.slab * 100)}%</b></div>
      <div class="slider-row"><span>店铺</span><input type="range" id="opShop" min="0" max="100" value="${s.opacity.shop * 100}"><b id="opShopV">${Math.round(s.opacity.shop * 100)}%</b></div>
      <div class="slider-row"><span>线条</span><input type="range" id="opLine" min="0" max="100" value="${s.opacity.line * 100}"><b id="opLineV">${Math.round(s.opacity.line * 100)}%</b></div>
      <div class="chk-row"><label><input type="checkbox" id="showLabels" ${s.showLabels ? 'checked' : ''}> 楼层标签</label></div>
      <div class="chk-row"><label><input type="checkbox" id="inertia" ${s.inertia ? 'checked' : ''}> 旋转惯性</label></div>
      <div class="slider-row"><span>层距</span><input type="range" id="gap" min="${CONFIG.floorGap.min}" max="${CONFIG.floorGap.max}" step="0.5" value="${s.gapScale}"><b id="gapV">×${s.gapScale}</b></div>
      <div class="sec">视图</div>
      <div class="btn-row">
        <button id="btnAxo">轴测</button><button id="btnTop">俯视</button><button id="btnReset">重置</button>
      </div>
      <div class="btn-row">
        <label class="chk-inline"><input type="checkbox" id="autoRot"> 自动旋转</label>
        <button id="btnPng">导出 PNG</button>
        <button id="btnAlign">校准模式</button>
      </div>
      <div class="sec">搜索</div>
      <div class="search-row"><input type="text" id="search" placeholder="输入 ZONE 编号，如 L2-ZONE-24" autocomplete="off"><div id="searchResults"></div></div>
      <div class="foot">中轴：中央中庭 MidAtrium<br>离线轴测楼层查看器 v1.0</div>`;

    const A = this.actions;
    const bind = (id, fn) => this.root.querySelector('#' + id).addEventListener('input', fn);
    bind('opSlab', e => { s.opacity.slab = e.target.value / 100; this._label('opSlabV', e.target.value); A.opacityChanged(); });
    bind('opShop', e => { s.opacity.shop = e.target.value / 100; this._label('opShopV', e.target.value); A.opacityChanged(); });
    bind('opLine', e => { s.opacity.line = e.target.value / 100; this._label('opLineV', e.target.value); A.opacityChanged(); });
    bind('gap', e => { s.gapScale = parseFloat(e.target.value); this.root.querySelector('#gapV').textContent = '×' + s.gapScale; A.gapChanged(); });
    this.root.querySelector('#showLabels').addEventListener('change', e => { s.showLabels = e.target.checked; A.labelsChanged(); });
    this.root.querySelector('#inertia').addEventListener('change', e => { s.inertia = e.target.checked; A.settingsChanged(); });
    this.root.querySelector('#autoRot').addEventListener('change', e => { s.autoRotate = e.target.checked; A.settingsChanged(); });
    this.root.querySelector('#btnAxo').addEventListener('click', () => A.viewPreset('axo'));
    this.root.querySelector('#btnTop').addEventListener('click', () => A.viewPreset('top'));
    this.root.querySelector('#btnReset').addEventListener('click', () => A.viewPreset('reset'));
    this.root.querySelector('#btnPng').addEventListener('click', () => A.exportPng());
    this.root.querySelector('#btnAlign').addEventListener('click', () => A.toggleAlign());
    for (const row of this.root.querySelectorAll('.floor-row')) {
      const id = row.dataset.floor;
      row.querySelector('.fvis').addEventListener('change', e => { s.floors[id].visible = e.target.checked; A.visibilityChanged(); });
      row.querySelector('.ffocus').addEventListener('click', () => A.toggleFocus(id));
      row.querySelector('.fname').addEventListener('click', () => A.toggleFocus(id));
    }
    const si = this.root.querySelector('#search');
    si.addEventListener('input', () => this._search(si.value));
    si.addEventListener('keydown', e => { if (e.key === 'Enter') { const first = this._matches && this._matches[0]; if (first) A.searchPick(first); } });
  }

  _label(id, v) { this.root.querySelector('#' + id).textContent = Math.round(v) + '%'; }

  _search(q) {
    const box = this.root.querySelector('#searchResults');
    q = q.trim().toLowerCase();
    if (!q) { box.innerHTML = ''; box.style.display = 'none'; this._matches = null; return; }
    const all = [];
    for (const f of this.app.data.floors) for (const z of f.zones) all.push(z);
    this._matches = all.filter(z => z.id.toLowerCase().includes(q)).slice(0, 12);
    box.innerHTML = this._matches.map(z => `<div class="sr" data-id="${z.id}">${z.id} · ${z.area_m2.toFixed(1)}㎡</div>`).join('');
    box.style.display = this._matches.length ? 'block' : 'none';
    for (const el of box.querySelectorAll('.sr'))
      el.addEventListener('click', () => { box.style.display = 'none'; this.actions.searchPick(all.find(z => z.id === el.dataset.id)); });
  }

  // 楼层显隐 / 聚焦的界面反馈
  refreshFloors() {
    const s = this.app.state;
    for (const row of this.root.querySelectorAll('.floor-row')) {
      const id = row.dataset.floor;
      row.querySelector('.fvis').checked = s.floors[id].visible;
      row.classList.toggle('focused', s.focusFloor === id);
    }
  }

  showTooltip(zone, x, y) {
    if (!zone) { this.tooltip.style.display = 'none'; return; }
    this.tooltip.style.display = 'block';
    this.tooltip.innerHTML = `<b>${zone.id}</b> · ${zone.area_m2.toFixed(1)}㎡`;
    this.tooltip.style.left = (x + 14) + 'px';
    this.tooltip.style.top = (y + 10) + 'px';
  }

  // 多选信息卡：zones 为已选店铺数组（main.js updateCard 传入）
  showCard(zones) {
    if (!zones || zones.length === 0) { this.card.style.display = 'none'; return; }
    const total = zones.reduce((a, z) => a + z.area_m2, 0);
    const rows = zones.map(z => {
      const floorId = z.id.split('-')[0];
      return `<div class="kv"><span>${z.id}</span><b>${z.area_m2.toFixed(1)}㎡ · ${floorId}${z.category && z.category !== 'SHOP' ? ' · ' + z.category : ''}</b></div>`;
    }).join('');
    this.card.style.display = 'block';
    this.card.innerHTML = `<button id="cardClose">×</button>
      <h2>已选 ${zones.length} 个店铺</h2>
      <div class="card-list">${rows}</div>
      <div class="kv"><span>总面积</span><b>${total.toFixed(2)} ㎡</b></div>
      <button id="cardClear" class="card-btn">清除全部</button>`;
    this.card.querySelector('#cardClose').addEventListener('click', () => this.actions.clearSelection());
    this.card.querySelector('#cardClear').addEventListener('click', () => this.actions.clearSelection());
  }
}
