// 几何构建：楼板（含洞口）、店铺、描边、选中高亮体块（开发文档 §5.2，v1.4 起取消竖向光柱体块）
import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { CONFIG } from './config.js';

// 本地多边形 → 世界平面（应用 align）；extra: {dx,dy,rot} 绕 pivot 的校准增量（align 模式）
export function makeWorldTransform(align, pivot, extra) {
  const r = (align.rot + (extra ? extra.rot : 0)) * Math.PI / 180;
  const c = Math.cos(r) * (align.scale || 1), s = Math.sin(r) * (align.scale || 1);
  const dx = align.dx + (extra ? extra.dx : 0), dy = align.dy + (extra ? extra.dy : 0);
  const rot = extra && extra.rot ? extra.rot * Math.PI / 180 : 0;
  const cr = Math.cos(rot), sr = Math.sin(rot);
  return p => {
    let x = c * p[0] - s * p[1] + dx;
    let y = s * p[0] + c * p[1] + dy;
    if (rot) { const rx = cr * (x - pivot[0]) - sr * (y - pivot[1]) + pivot[0];
               const ry = sr * (x - pivot[0]) + cr * (y - pivot[1]) + pivot[1]; x = rx; y = ry; }
    return [x, y];
  };
}

// 统一绕向：绕 X +90° 后 Shape 的“正面”转为朝上（+Y），因此外环取顺时针、洞口取逆时针
//（x 右、y = world.y 的 Shape 平面内；three 的 ShapeUtils 约定在此按翻转后的朝向定）
function fixWinding(pts, wantCW) {
  const isCW = THREE.ShapeUtils.isClockWise(pts.map(p => new THREE.Vector2(p[0], p[1])));
  if (isCW === wantCW) return pts;
  return pts.slice().reverse();
}

function shapeFrom(ptsWorld, holesWorld) {
  const outer = fixWinding(ptsWorld, true)
    .map(p => new THREE.Vector2(p[0], p[1]));
  const shape = new THREE.Shape(outer);
  for (const h of holesWorld || []) {
    shape.holes.push(new THREE.Path(
      fixWinding(h, false).map(p => new THREE.Vector2(p[0], p[1]))));
  }
  return shape;
}

// Shape 在 (x, y=world.y) 平面 → 绕 X +90°：world.y → +Z，挤出 +z → 向下（-Y），顶面在 y=0
function extrudeDown(shape, depth) {
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 4 });
  geo.rotateX(Math.PI / 2);
  return geo;
}

export function buildSlab(floorData, toWorld) {
  const outlineW = floorData.outline.map(toWorld);
  const holesW = (floorData.slab_holes || []).map(h => h.polygon.map(toWorld));
  const shape = shapeFrom(outlineW, holesW);
  const geo = extrudeDown(shape, CONFIG.slabThickness);
  const topMat = new THREE.MeshLambertMaterial({
    color: CONFIG.colors.slabTop, side: THREE.FrontSide,
  });
  const sideMat = new THREE.MeshLambertMaterial({ color: CONFIG.colors.slabSide });
  const mesh = new THREE.Mesh(geo, [topMat, sideMat]);   // group0=顶/底盖 group1=侧壁(含洞口内壁)
  mesh.userData.kind = 'slab';
  return { mesh, outlineW, holesW };
}

// 翻转三角形索引绕向（b/c 交换）：用于 rotateX(+90°) 后让 ShapeGeometry 正面朝上
function flipTriangleWinding(geo) {
  const idx = geo.index;
  if (!idx) return;
  for (let i = 0; i < idx.count; i += 3) {
    const b = idx.getX(i + 1), c = idx.getX(i + 2);
    idx.setX(i + 1, c); idx.setX(i + 2, b);
  }
  idx.needsUpdate = true;
}

export function buildShopMesh(zone, toWorld) {
  const polyW = zone.polygon.map(toWorld);
  const holesW = (zone.holes || []).map(h => h.map(toWorld));
  const shape = shapeFrom(polyW, holesW);
  const geo = new THREE.ShapeGeometry(shape, 4);
  geo.rotateX(Math.PI / 2);
  flipTriangleWinding(geo);            // ShapeGeometry 恒为同向绕向，翻转索引使正面朝上
  geo.translate(0, CONFIG.shopLift, 0);
  const mat = new THREE.MeshLambertMaterial({
    color: CONFIG.colors.shopFill,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData = { kind: 'shop', zone, polyW };
  return mesh;
}

// 店铺选中时的抬升体块（按 1 m 预挤出，动画改 scale.y）
export function buildShopBlock(zone, toWorld) {
  const polyW = zone.polygon.map(toWorld);
  const shape = shapeFrom(polyW, (zone.holes || []).map(h => h.map(toWorld)));
  const geo = extrudeDown(shape, 1);          // y ∈ [-1, 0]
  geo.scale(1, -1, 1);                        // 翻转 → y ∈ [0, 1]（绕向反转，材质 DoubleSide）
  geo.translate(0, CONFIG.shopLift, 0);       // 底面落在店铺面
  const mat = new THREE.MeshLambertMaterial({ color: CONFIG.colors.select, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.scale.y = 0.0001;
  mesh.visible = false;
  mesh.renderOrder = 1000;
  mesh.userData = { kind: 'shopBlock', zone };
  return mesh;
}

// ---------- 描边（LineSegments2，可变线宽） ----------
const lineMaterials = [];
export function lineMaterial(color, widthPx, opacity) {
  const m = new LineMaterial({
    color, linewidth: widthPx, transparent: true, opacity,
    depthTest: true, depthWrite: false,
  });
  lineMaterials.push(m);
  return m;
}
export function setLineResolution(w, h) {
  for (const m of lineMaterials) m.resolution.set(w, h);
}

function mergeSegments(rings3, positions) {
  // rings3: 闭合环数组（THREE.Vector3 列表，不重复首尾）；输出两两线段
  for (const ring of rings3) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b2 = ring[(i + 1) % n];
      positions.push(a.x, a.y, a.z, b2.x, b2.y, b2.z);
    }
  }
}

export function buildSlabEdges(outlineW, holesW) {
  const positions = [];
  const y0 = 0.02, y1 = -CONFIG.slabThickness - 0.02;   // 略外扩，避免与面片 z-fight
  const toV = (p, y) => new THREE.Vector3(p[0], y, p[1]);
  const rings = [outlineW, ...(holesW || [])];
  const top = rings.map(r => r.map(p => toV(p, y0)));
  const bot = rings.map(r => r.map(p => toV(p, y1)));
  mergeSegments(top, positions);
  mergeSegments(bot, positions);
  // 转角竖线（外轮廓）
  top[0].forEach((v, i) => positions.push(v.x, v.y, v.z, bot[0][i].x, bot[0][i].y, bot[0][i].z));
  const geo = new LineSegmentsGeometry();
  geo.setPositions(positions);
  const lines = new LineSegments2(geo, lineMaterial(CONFIG.colors.edge, CONFIG.lineWidth.slab, 1));
  lines.userData.kind = 'slabEdges';
  return lines;
}

export function buildShopEdges(shopMeshes) {
  const positions = [];
  for (const m of shopMeshes) {
    const ring = m.userData.polyW.map(p => new THREE.Vector3(p[0], CONFIG.shopLift + 0.01, p[1]));
    mergeSegments([ring], positions);
  }
  const geo = new LineSegmentsGeometry();
  geo.setPositions(positions);
  const lines = new LineSegments2(geo, lineMaterial(CONFIG.colors.shopEdge, CONFIG.lineWidth.shop, 1));
  lines.userData.kind = 'shopEdges';
  return lines;
}

// 单个店铺高亮描边（选中时）
export function buildHighlightEdges(zone, toWorld) {
  const ring = zone.polygon.map(toWorld)
    .map(p => new THREE.Vector3(p[0], CONFIG.shopLift + 0.02, p[1]));
  const positions = [];
  mergeSegments([ring], positions);
  const geo = new LineSegmentsGeometry();
  geo.setPositions(positions);
  const lines = new LineSegments2(geo, lineMaterial(CONFIG.colors.select, CONFIG.lineWidth.select, 1));
  lines.visible = false;
  return lines;
}

// 校准模式用：世界坐标折线（baseline / 扶梯叠加、圆形参照）
export function buildWorldPolyline(ptsWorld, y, color, dashed) {
  const pts = ptsWorld.map(p => new THREE.Vector3(p[0], y, p[1]));
  if (pts.length > 2 && (pts[0].distanceTo(pts[pts.length - 1]) > 1e-6)) pts.push(pts[0].clone());
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = dashed
    ? new THREE.LineDashedMaterial({ color, dashSize: 2, gapSize: 1.2, transparent: true, opacity: 0.9 })
    : new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
  const line = new THREE.Line(geo, mat);
  if (dashed) line.computeLineDistances();
  return line;
}
export function buildCircle(center, radius, y, color) {
  const pts = [];
  for (let i = 0; i <= 64; i++) {
    const a = i / 64 * Math.PI * 2;
    pts.push(new THREE.Vector3(center[0] + radius * Math.cos(a), y, center[1] + radius * Math.sin(a)));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  return new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
}
