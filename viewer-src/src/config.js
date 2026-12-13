// 集中配置：配色 / 标高 / 默认值（PRD §7，v1.4 起按需求方新视觉规范）
export const CONFIG = {
  colors: {
    slabTop: 0xDCDCDC,      // 楼板基底（浅灰）
    slabSide: 0xB8B8B8,     // 楼板侧面、洞口内壁（灰）
    edge: 0x666666,         // 外轮廓、洞口描边（灰）
    shopFill: 0xFFFFFF,     // 店铺填充（白）
    shopEdge: 0x3A3A3A,     // 店铺轮廓（深灰）
    select: 0xE8743B,       // 选中高亮（橙）
    hover: 0xF6C9A8,        // 悬停
    background: [0xFFFFFF, 0xF3F1EE],
    ghost: 0.15,            // 聚焦时其他楼层虚影不透明度系数
  },
  slabThickness: 1.0,       // 楼板视觉厚度（m，与层距无关）
  shopLift: 0.05,           // 店铺面抬高，防 Z-fighting
  selectLift: 3.0,          // 选中店铺抬升高度（m）
  selectAnimMs: 200,
  floorGap: { min: 1, max: 12, default: 6 },     // 层距放大
  opacity: { slab: 0.85, shop: 0.8, line: 1.0 },
  camera: {
    azimuth: 72, elevation: 32,
    elMin: 10, elMax: 89.9,
    zoomMin: 0.3, zoomMax: 8,
    rotateSpeed: 0.3, pitchSpeed: 0.25,          // deg / px
    inertiaDecay: 0.9,
    distance: 1000, near: 1, far: 3000,
    margin: 1.18,                                 // 初始取景余量
  },
  lineWidth: { slab: 2, shop: 1.5, select: 3 },
  pick: { dragThresholdPx: 4, dblMs: 500 },
};

export const FLOOR_ORDER = ['B1', 'L1', 'L2', 'L3', 'L4', 'L5'];

export function floorIndex(id) { return FLOOR_ORDER.indexOf(id); }
