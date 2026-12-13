# -*- coding: utf-8 -*-
"""
build_floors.py  v3  —  VirtualMall 楼层数据预处理（参考实现 / 可行性验证版）

功能
  1. 读取 B1/L1..L5_base.svg（剔除内嵌参考位图）
  2. 展开全部 transform，统一到“各楼层店铺本地坐标系”（DXF 米制）
       - 店铺：      <path class="space">
       - 外轮廓：    inkscape:label="Outline"（无则取面积最大的非店铺路径）
       - 共享要素：  按 FEATURE_RULES 识别（中庭 / 扶梯 / Baseline），支持 C/S/Q 曲线（折线化）
  3. 楼层对齐
       - L1..L4：相邻楼层“完全相同墙线”投票求平移（auto-edge-match）
       - L5     ：L5 与 L4 店铺围合的圆形洞口（L4→L5 扶梯口）为同一位置 → 圆心重合（auto-circle-match），旋转 0°
       - B1     ：旋转由墙线主方向校验（=0°）；平移 = B1 外轮廓与 L3 Baseline 平行边拟合后居中，
                  再以“B1 扶梯与 L1 同位、不得压店铺”求最大净距细化（auto-baseline+escalator）
       - 其它   ：data/align.json 人工值覆盖；data/align.candidates.json 作为校准模式的预填值
  4. 共享要素落位：中庭（L3 绘制）→ L2/L3/L4 楼板开洞；扶梯（L1 绘制）→ B1/L1 竖向体块 + L1 楼板开洞
     按楼层调整洞口（HOLE_ADJUST）；派生要素（DERIVED_FEATURES，如 L4→L5 扶梯与 L5 开洞）
  5. 中轴（竖向旋转轴）：L1-L4 中庭平面几何中心（全部中庭多边形世界坐标包围盒中心）
  6. 输出 data/floors.json（可读）与 data/floors.js（window.MALL_DATA=...，供 file:// 直接加载）

仅依赖 Python 3 标准库。用法（项目根目录）： python tools\\build_floors.py
"""
import os, re, math, json, collections
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ------------------------------------------------------------ 配置
# id, 标高(m, 楼板顶面), 层高(m)
FLOORS = [
    ('B1', -6.0, 6.0),
    ('L1',  0.0, 6.0),
    ('L2',  6.0, 5.4),
    ('L3', 11.4, 5.4),
    ('L4', 16.8, 5.4),
    ('L5', 22.2, 5.4),
]
REF = 'L1'                                            # 世界坐标系 = L1 本地坐标系
AUTO_CHAIN = [('L1', 'L2'), ('L2', 'L3'), ('L3', 'L4')]
# (源楼层, inkscape:label 正则, 类型, 开洞楼层, 竖向体块覆盖楼层, 顶部取值)
#   顶部取值 'ceiling' = 最高覆盖楼层的层顶（标高+层高）；'floor' = 最高覆盖楼层的楼面标高
FEATURE_RULES = [
    ('L3', r'atr',      'atrium',    ['L2', 'L3', 'L4'], ['L1', 'L2', 'L3', 'L4'], 'ceiling'),   # 中庭 0 → 22.2 m
    ('L1', r'elevator', 'escalator', ['L1'],             ['B1', 'L1'],             'floor'),     # 扶梯 -6 → 0 m
]
# 个别楼层不开某个洞口时在此登记，例如 {('L4', 'SouthAtrum1')}
HOLE_EXCLUDE = set()
# 按楼层调整洞口（世界坐标：先绕洞口形心等比缩放，再平移 dx/dy，单位 m）
#   L4 南中庭：原位置压 L4-ZONE-20/23/26 → 缩放 0.81 + 平移 (4.5, -2.5)
#   约束：与 L4、L5 店铺净距 ≥ 0.5 m；≥ 85% 落在原中庭投影内（与 L2/L3 洞口上下贯通）；在此前提下面积最大
HOLE_ADJUST = {
    ('L4', 'SouthAtrum1'): dict(scale=0.81, dx=4.5, dy=-2.5),
}
# 竖向体块覆盖楼层的单独设置（覆盖 FEATURE_RULES 默认值）
SPAN_OVERRIDE = {
    'SouthAtrum1': (['L1', 'L2', 'L3'], 'ceiling'),     # 0 → 16.8 m；L4 以上由 L4→L5 扶梯接续
}
# 派生要素：以某要素在某层“调整后”的洞口为准生成新要素
DERIVED_FEATURES = [
    dict(label='SouthEscalator_L4L5', type='escalator', from_label='SouthAtrum1', from_floor='L4',
         hole_floors=['L5'], span_floors=['L4', 'L5'], top='floor'),        # 16.8 → 22.2 m，L5 楼板开洞
]
# 圆形共享洞口对齐：target 与 ref 楼层店铺围合的圆形洞口为同一位置（圆心重合，旋转 0）
CIRCLE_ALIGN = [
    dict(floor='L5', ref='L4', seed_ref_world=(79.0, 215.0), seed_local=(74.0, 185.0), r_range=(6.0, 12.0)),
]
BASELINE = ('L3', r'^baseline$')                      # B1 对齐目标（地块轮廓）
BASELINE_FIT_FLOOR = 'B1'
PIVOT_FEATURE_TYPE = 'atrium'

# 旋转中轴（竖向旋转轴的平面位置，世界坐标）：
#   None                    -> 自动：全部中庭世界坐标包围盒中心（原行为）
#   ('feature', label)      -> 指定要素（世界坐标）的形心，例如中央中庭 MidAtrium
#   [x, y]                  -> 直接指定世界坐标
# 2026-12-14 按需求方标注（docs/images/axo_v5_b.png 红线）：中轴移至中央中庭 MidAtrium 中心，
# 在该标注视角（az -108°, el 40°）下与红线偏差 < 3 m，属手绘标注容差。
PIVOT_OVERRIDE = ('feature', 'MidAtrium')

INK_LABEL = '{http://www.inkscape.org/namespaces/inkscape}label'

# ------------------------------------------------------------ 2D 仿射
I = (1, 0, 0, 1, 0, 0)
def mul(a, b):
    return (a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1], a[0]*b[2]+a[2]*b[3],
            a[1]*b[2]+a[3]*b[3], a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5])
def inv(m):
    a, b, c, d, e, f = m; det = a*d-b*c
    return (d/det, -b/det, -c/det, a/det, (c*f-d*e)/det, (b*e-a*f)/det)
def ap(m, p):
    return (m[0]*p[0]+m[2]*p[1]+m[4], m[1]*p[0]+m[3]*p[1]+m[5])
def parse_transform(t):
    M = I
    for name, args in re.findall(r'(\w+)\s*\(([^)]*)\)', t or ''):
        v = [float(x) for x in re.split(r'[\s,]+', args.strip()) if x]
        if name == 'matrix': m = tuple(v)
        elif name == 'translate': m = (1, 0, 0, 1, v[0], v[1] if len(v) > 1 else 0)
        elif name == 'scale': m = (v[0], 0, 0, v[1] if len(v) > 1 else v[0], 0, 0)
        elif name == 'rotate':
            r = math.radians(v[0]); c, s = math.cos(r), math.sin(r); m = (c, s, -s, c, 0, 0)
            if len(v) == 3: m = mul(mul((1, 0, 0, 1, v[1], v[2]), m), (1, 0, 0, 1, -v[1], -v[2]))
        else: m = I
        M = mul(M, m)
    return M
def align_matrix(a):
    """world = R(rot)·scale·local + (dx,dy)"""
    r = math.radians(a.get('rot', 0.0)); s = a.get('scale', 1.0)
    return (math.cos(r)*s, math.sin(r)*s, -math.sin(r)*s, math.cos(r)*s, a.get('dx', 0.0), a.get('dy', 0.0))

# ------------------------------------------------------------ path 解析（直线 + 三次/二次贝塞尔折线化）
def _bez(p0, p1, p2, p3, n=12):
    out = []
    for k in range(1, n+1):
        t = k/n; a = (1-t)**3; b = 3*(1-t)**2*t; c = 3*(1-t)*t*t; d = t**3
        out.append((a*p0[0]+b*p1[0]+c*p2[0]+d*p3[0], a*p0[1]+b*p1[1]+c*p2[1]+d*p3[1]))
    return out
def parse_path(d):
    toks = re.findall(r'[MmLlHhVvZzCcSsQqTtAa]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?', d or '')
    polys, pts = [], []; i = 0; cur = (0.0, 0.0); start = cur; cmd = None; lastc = None
    while i < len(toks):
        if toks[i].isalpha(): cmd = toks[i]; i += 1
        if cmd in 'Zz':
            if pts: polys.append(pts); pts = []
            cur = start; lastc = None; continue
        rel = cmd.islower(); C = cmd.upper()
        n = {'M': 2, 'L': 2, 'T': 2, 'H': 1, 'V': 1, 'C': 6, 'S': 4, 'Q': 4, 'A': 7}[C]
        v = [float(x) for x in toks[i:i+n]]; i += n
        R = (lambda x, y: (cur[0]+x, cur[1]+y)) if rel else (lambda x, y: (x, y))
        if C == 'M':
            if pts: polys.append(pts)
            cur = R(v[0], v[1]); start = cur; pts = [cur]; cmd = 'l' if rel else 'L'; lastc = None; continue
        if C == 'L': cur = R(v[0], v[1]); pts.append(cur); lastc = None
        elif C == 'H': cur = (cur[0]+v[0] if rel else v[0], cur[1]); pts.append(cur); lastc = None
        elif C == 'V': cur = (cur[0], cur[1]+v[0] if rel else v[0]); pts.append(cur); lastc = None
        elif C == 'C':
            p1, p2, p3 = R(v[0], v[1]), R(v[2], v[3]), R(v[4], v[5]); pts += _bez(cur, p1, p2, p3); lastc = p2; cur = p3
        elif C == 'S':
            p1 = (2*cur[0]-lastc[0], 2*cur[1]-lastc[1]) if lastc else cur
            p2, p3 = R(v[0], v[1]), R(v[2], v[3]); pts += _bez(cur, p1, p2, p3); lastc = p2; cur = p3
        elif C == 'Q':
            q, p3 = R(v[0], v[1]), R(v[2], v[3])
            p1 = (cur[0]+2/3*(q[0]-cur[0]), cur[1]+2/3*(q[1]-cur[1])); p2 = (p3[0]+2/3*(q[0]-p3[0]), p3[1]+2/3*(q[1]-p3[1]))
            pts += _bez(cur, p1, p2, p3); cur = p3; lastc = None
        else:  # T / A：取端点（当前数据中未出现）
            cur = R(v[-2], v[-1]); pts.append(cur); lastc = None
    if pts: polys.append(pts)
    out = []
    for P in polys:
        Q = []
        for p in P:
            if not Q or math.hypot(p[0]-Q[-1][0], p[1]-Q[-1][1]) > 1e-6: Q.append(p)
        if len(Q) > 1 and math.hypot(Q[0][0]-Q[-1][0], Q[0][1]-Q[-1][1]) < 1e-6: Q.pop()
        if len(Q) >= 3: out.append(Q)
    return out

# ------------------------------------------------------------ 几何工具
def area(P):
    return sum(P[k][0]*P[(k+1) % len(P)][1]-P[(k+1) % len(P)][0]*P[k][1] for k in range(len(P)))/2
def bbox(P):
    xs = [p[0] for p in P]; ys = [p[1] for p in P]; return min(xs), min(ys), max(xs), max(ys)
def centroid(P):
    A = area(P); cx = cy = 0.0
    for k in range(len(P)):
        x0, y0 = P[k]; x1, y1 = P[(k+1) % len(P)]; c = x0*y1-x1*y0; cx += (x0+x1)*c; cy += (y0+y1)*c
    return cx/(6*A), cy/(6*A)
def pip(p, P):
    x, y = p; ins = False; j = len(P)-1
    for i in range(len(P)):
        xi, yi = P[i]; xj, yj = P[j]
        if (yi > y) != (yj > y) and x < (xj-xi)*(y-yi)/(yj-yi)+xi: ins = not ins
        j = i
    return ins
def densify(P, step):
    out = []
    for k in range(len(P)):
        a, b = P[k], P[(k+1) % len(P)]; L = math.hypot(b[0]-a[0], b[1]-a[1]); n = max(1, int(L/step))
        for t in range(n): out.append((a[0]+(b[0]-a[0])*t/n, a[1]+(b[1]-a[1])*t/n))
    return out
def r3(P): return [[round(x, 3), round(y, 3)] for x, y in P]

# ------------------------------------------------------------ B1 对齐：Baseline 平行边拟合 + 扶梯净距细化
def long_segs(P, min_len=15.0):
    out = []
    for k in range(len(P)):
        a, b = P[k], P[(k+1) % len(P)]; L = math.hypot(b[0]-a[0], b[1]-a[1])
        if L >= min_len:
            d = ((b[0]-a[0])/L, (b[1]-a[1])/L); n = (-d[1], d[0])
            out.append(dict(a=a, b=b, mid=((a[0]+b[0])/2, (a[1]+b[1])/2), ang=math.degrees(math.atan2(d[1], d[0])) % 180, n=n, c=n[0]*a[0]+n[1]*a[1]))
    return out
def _solve3(A, y):
    # 最小二乘：(A^T A) x = A^T y，3x3 高斯消元
    M = [[sum(r[i]*r[j] for r in A) for j in range(3)] + [sum(r[i]*v for r, v in zip(A, y))] for i in range(3)]
    for i in range(3):
        piv = max(range(i, 3), key=lambda r: abs(M[r][i])); M[i], M[piv] = M[piv], M[i]
        for r in range(3):
            if r != i:
                f = M[r][i]/M[i][i]; M[r] = [x-f*z for x, z in zip(M[r], M[i])]
    return [M[i][3]/M[i][i] for i in range(3)]
def baseline_fit(src_outline, base_world, ang_tol=1.0, max_off=30.0):
    """B1 外轮廓与 Baseline 主要边逐一平行（旋转≈0）。
    1) 质心粗对位后按方向配对长边；2) 最小二乘求相似变换 s·p+t；
    3) B1 为 DXF 米制，强制 s=1：取“以 B1 质心为中心”的等效平移，使 B1 居中于 Baseline。"""
    cs, cb = centroid(src_outline), centroid(base_world); t0 = (cb[0]-cs[0], cb[1]-cs[1])
    S, T = long_segs(src_outline), long_segs(base_world); A, y, pairs = [], [], []
    for e in S:
        best = None
        for f in T:
            da = abs((e['ang']-f['ang']+90) % 180-90)
            if da > ang_tol: continue
            m = (e['mid'][0]+t0[0], e['mid'][1]+t0[1]); off = abs(f['n'][0]*m[0]+f['n'][1]*m[1]-f['c'])
            if off < max_off and (best is None or off < best[0]): best = (off, f)
        if best:
            f = best[1]; n2, c2 = f['n'], f['c']
            if n2[0]*e['n'][0]+n2[1]*e['n'][1] < 0: n2, c2 = (-n2[0], -n2[1]), -c2
            A.append([e['c'], n2[0], n2[1]]); y.append(c2); pairs.append((round(e['ang'], 2), round(f['ang'], 2)))
    s, tx, ty = _solve3(A, y)
    resid = [abs(r[0]*s+r[1]*tx+r[2]*ty-v) for r, v in zip(A, y)]
    t = (s*cs[0]+tx-cs[0], s*cs[1]+ty-cs[1])
    return dict(t=t, sim_scale=s, pairs=pairs, sim_resid_max=max(resid))
def _pseg(p, a, b):
    vx, vy = b[0]-a[0], b[1]-a[1]; L2 = vx*vx+vy*vy
    u = 0 if L2 == 0 else max(0, min(1, ((p[0]-a[0])*vx+(p[1]-a[1])*vy)/L2))
    return math.hypot(p[0]-a[0]-u*vx, p[1]-a[1]-u*vy)
def clearance(t, feats_world, zones, big=1500.0):
    """扶梯(世界坐标)放入 B1 本地坐标后，与 B1 店铺的最小净距；压在店铺上返回负值"""
    polys = [z['polygon'] for z in zones if z['area_m2'] < big]
    segs = [(P[k], P[(k+1) % len(P)]) for P in polys for k in range(len(P))]
    best = 1e9
    for W in feats_world:
        L = [(x-t[0], y-t[1]) for x, y in W]
        cx, cy = centroid(L)
        if any(pip((cx, cy), P) for P in polys): return -1.0
        for p in densify(L, 1.0):
            if any(pip(p, P) for P in polys): return -1.0
            best = min(best, min(_pseg(p, a, b) for a, b in segs))
    return best
def fit_b1(src_outline, base_world, esc_world, zones, search=6.0, step=1.0, w=0.15, cap=2.0):
    bf = baseline_fit(src_outline, base_world); t0 = bf['t']; best = None
    n = int(search/step)
    for i in range(-n, n+1):
        for j in range(-n, n+1):
            t = (t0[0]+i*step, t0[1]+j*step); cl = clearance(t, esc_world, zones) if esc_world else cap
            if cl < 0: continue
            sc = min(cl, cap)-w*math.hypot(i*step, j*step)
            if best is None or sc > best[0]: best = (sc, t, cl)
    t, cl = (best[1], best[2]) if best else (t0, None)
    return dict(dx=round(t[0], 3), dy=round(t[1], 3), rot=0.0, scale=1.0,
                baseline_center=[round(t0[0], 3), round(t0[1], 3)], baseline_sim_scale=round(bf['sim_scale'], 4),
                baseline_edge_pairs=len(bf['pairs']), escalator_clearance_m=None if cl is None else round(cl, 2))

def wall_direction(fl):
    """店铺墙线主方向（按长度加权，0.05° 分辨率），用于校验楼层间是否存在旋转"""
    h = collections.Counter()
    for z in fl['zones']:
        P = z['polygon']
        for k in range(len(P)):
            a, b = P[k], P[(k+1) % len(P)]; L = math.hypot(b[0]-a[0], b[1]-a[1])
            if L > 1.5: h[round((math.degrees(math.atan2(b[1]-a[1], b[0]-a[0])) % 180)/0.05)] += L
    return h.most_common(1)[0][0]*0.05

# ------------------------------------------------------------ 圆形洞口拟合（L5 ↔ L4 对齐）
def _circle_lsq(pts):
    A = [[2*x, 2*y, 1.0] for x, y in pts]; y = [x*x+yy*yy for x, yy in pts]
    a, b, c = _solve3(A, y); return (a, b), math.sqrt(c+a*a+b*b)
def ransac_circle(pts, seed, r_range, radius=14.0, iters=3000, tol=0.08):
    import random
    rng = random.Random(0)
    P = [p for p in pts if math.hypot(p[0]-seed[0], p[1]-seed[1]) < radius]
    best = None
    for _ in range(iters):
        try: c, r = _circle_lsq(rng.sample(P, 3))
        except (ZeroDivisionError, ValueError): continue
        if not (r_range[0] < r < r_range[1]): continue
        inl = [p for p in P if abs(math.hypot(p[0]-c[0], p[1]-c[1])-r) < tol]
        if best is None or len(inl) > len(best): best = inl
    c, r = _circle_lsq(best)
    err = max(abs(math.hypot(p[0]-c[0], p[1]-c[1])-r) for p in best)
    return c, r, len(best), err

def adjust_poly(W, adj):
    """世界坐标洞口：绕形心等比缩放后平移"""
    c = centroid(W); s = adj.get('scale', 1.0); dx = adj.get('dx', 0.0); dy = adj.get('dy', 0.0)
    return [(c[0]+s*(x-c[0])+dx, c[1]+s*(y-c[1])+dy) for x, y in W]

def hole_check(L, outline, zones):
    """洞口（楼层本地坐标）校验：在外轮廓内比例、压店铺比例、与店铺最小净距(m，压店铺时为负)"""
    samp = densify(L, 0.5)
    inside = sum(pip(p, outline) for p in samp)/len(samp) if outline else 0
    over = sum(any(pip(p, z['polygon']) for z in zones) for p in samp)/len(samp)
    if any(pip(v, L) for z in zones for v in z['polygon']): over = max(over, 0.01)   # 店铺整块落在洞内
    segs = [(z['polygon'][k], z['polygon'][(k+1) % len(z['polygon'])]) for z in zones for k in range(len(z['polygon']))]
    clr = min(_pseg(p, a, b) for p in densify(L, 1.0) for a, b in segs)
    return round(inside, 2), round(over, 2), round(clr if over == 0 else -clr, 2)

# ------------------------------------------------------------ 读取单层 SVG
def load_floor(fid):
    s = open(os.path.join(ROOT, fid + '_base.svg'), encoding='utf-8').read()
    s = re.sub(r'((?:xlink:)?href)="data:[^"]*"', r'\1=""', s)              # 剔除内嵌位图
    root = ET.fromstring(s.encode('utf-8'))
    zones, others = [], []
    def walk(e, M, hidden):
        M2 = mul(M, parse_transform(e.get('transform'))); h = hidden or 'display:none' in (e.get('style') or '')
        if e.tag.split('}')[-1] == 'path':
            if e.get('class') == 'space':
                title = ''.join((ch.text or '') for ch in e if ch.tag.split('}')[-1] == 'title').strip()
                zones.append(dict(el=e, M=M2, title=title))
            elif not h:
                others.append(dict(el=e, M=M2, label=(e.get(INK_LABEL) or '').strip()))
        for ch in e: walk(ch, M2, h)
    walk(root, I, False)
    if not zones: raise RuntimeError(fid + ': 未找到 class="space" 的店铺路径')
    Mz_inv = inv(zones[0]['M'])
    out_z = []
    for z in zones:
        e = z['el']; polys = sorted(parse_path(e.get('d')), key=lambda P: -abs(area(P)))
        out_z.append(dict(id=e.get('id'), code=e.get('data-space-code') or '', category=e.get('data-category') or '',
                          area_m2=float(e.get('data-area-m2') or 0), title=z['title'],
                          polygon=r3(polys[0]), holes=[r3(P) for P in polys[1:]],
                          calc_area_m2=round(abs(area(polys[0]))-sum(abs(area(P)) for P in polys[1:]), 2)))
    paths = []
    for o in others:   # 非店铺路径 → 店铺本地坐标
        for P in parse_path(o['el'].get('d')):
            paths.append(dict(id=o['el'].get('id'), label=o['label'], poly=[ap(Mz_inv, ap(o['M'], p)) for p in P]))
    return dict(id=fid, source=root.get('data-source'), zones=out_z, paths=paths)

def pick_outline(fl, feature_ids):
    cand = [p for p in fl['paths'] if p['label'].lower() == 'outline']
    if not cand: cand = [p for p in fl['paths'] if id(p) not in feature_ids]
    return max(cand, key=lambda p: abs(area(p['poly'])))['poly'] if cand else []

# ------------------------------------------------------------ 自动对齐（相同墙线投票）
def edges(fl, min_len=2.0):
    E = []
    for z in fl['zones']:
        P = z['polygon']
        for k in range(len(P)):
            a, b = P[k], P[(k+1) % len(P)]
            if math.hypot(b[0]-a[0], b[1]-a[1]) > min_len: E.append((round(b[0]-a[0], 2), round(b[1]-a[1], 2), a))
    return E
def auto_translate(A, B):
    idx = collections.defaultdict(list)
    for vx, vy, b in edges(B): idx[(vx, vy)].append(b)
    votes = collections.Counter(); raw = collections.defaultdict(list)
    for vx, vy, a in edges(A):
        for b in idx.get((vx, vy), []):
            t = (b[0]-a[0], b[1]-a[1]); key = (round(t[0]), round(t[1])); votes[key] += 1; raw[key].append(t)
    if not votes: return None, 0
    key, n = votes.most_common(1)[0]; ts = raw[key]
    return (sum(t[0] for t in ts)/len(ts), sum(t[1] for t in ts)/len(ts)), n

# ------------------------------------------------------------ 主流程
def main():
    data_dir = os.path.join(ROOT, 'data'); os.makedirs(data_dir, exist_ok=True)
    floors = {fid: load_floor(fid) for fid, _, _ in FLOORS}
    elev = {fid: e for fid, e, _ in FLOORS}; hgt = {fid: h for fid, _, h in FLOORS}

    # 1) 共享要素与 Baseline 识别
    raw_feats, feat_ids, baseline = [], set(), None
    for src, pat, typ, holes_on, spans, top_mode in FEATURE_RULES:
        for p in floors[src]['paths']:
            if re.search(pat, p['label'], re.I):
                raw_feats.append(dict(src=src, typ=typ, holes_on=[f for f in holes_on if (f, p['label']) not in HOLE_EXCLUDE],
                                      spans=spans, top_mode=top_mode, p=p)); feat_ids.add(id(p))
    for p in floors[BASELINE[0]]['paths']:
        if re.search(BASELINE[1], p['label'], re.I): baseline = p; feat_ids.add(id(p))
    outlines = {fid: pick_outline(floors[fid], feat_ids) for fid in floors}

    # 2) 对齐
    align = {REF: dict(dx=0.0, dy=0.0, rot=0.0, scale=1.0, method='reference')}
    for a, b in AUTO_CHAIN:
        t, n = auto_translate(floors[a], floors[b])
        if t is None or n < 5 or a not in align: continue
        align[b] = dict(dx=round(align[a]['dx']-t[0], 3), dy=round(align[a]['dy']-t[1], 3), rot=0.0, scale=1.0,
                        method='auto-edge-match', votes=n)
    if baseline and BASELINE[0] in align and outlines.get(BASELINE_FIT_FLOOR):
        Mb = align_matrix(align[BASELINE[0]]); base_w = [ap(Mb, p) for p in baseline['poly']]
        esc_w = [[ap(align_matrix(align[f['src']]), p) for p in f['p']['poly']] for f in raw_feats
                 if BASELINE_FIT_FLOOR in f['spans'] and f['src'] in align]
        rot_check = round(wall_direction(floors[BASELINE_FIT_FLOOR])-wall_direction(floors[REF]), 2)
        fit = fit_b1(outlines[BASELINE_FIT_FLOOR], base_w, esc_w, floors[BASELINE_FIT_FLOOR]['zones'])
        align[BASELINE_FIT_FLOOR] = dict(fit, wall_dir_diff_deg=rot_check, method='auto-baseline+escalator',
                                         target=BASELINE[0] + ':' + baseline['label'])
    for ca in CIRCLE_ALIGN:
        tgt, ref = ca['floor'], ca['ref']
        if ref not in align or tgt in align: continue
        Mr = align_matrix(align[ref])
        cr, rr, nr, er = ransac_circle([ap(Mr, p) for z in floors[ref]['zones'] for p in z['polygon']], ca['seed_ref_world'], ca['r_range'])
        ct, rt, nt, et = ransac_circle([tuple(p) for z in floors[tgt]['zones'] for p in z['polygon']], ca['seed_local'], ca['r_range'])
        align[tgt] = dict(dx=round(cr[0]-ct[0], 3), dy=round(cr[1]-ct[1], 3), rot=0.0, scale=1.0,
                          method='auto-circle-match', ref=ref,
                          circle_ref=dict(center=[round(cr[0], 3), round(cr[1], 3)], r=round(rr, 3), inliers=nr, max_err=round(er, 3)),
                          circle_tgt=dict(r=round(rt, 3), inliers=nt, max_err=round(et, 3)))
    manual_path = os.path.join(data_dir, 'align.json')
    if os.path.exists(manual_path):
        for fid, v in json.load(open(manual_path, encoding='utf-8')).items():
            if fid.startswith('_'): continue
            m = dict(dx=0.0, dy=0.0, rot=0.0, scale=1.0); m.update(v); m['method'] = 'manual'; align[fid] = m
    for fid, _, _ in FLOORS:
        align.setdefault(fid, dict(dx=0.0, dy=0.0, rot=0.0, scale=1.0, method='unaligned'))
    cand_path = os.path.join(data_dir, 'align.candidates.json')
    candidates = {k: v for k, v in json.load(open(cand_path, encoding='utf-8')).items() if not k.startswith('_')} \
        if os.path.exists(cand_path) else {}
    candidates = {k: v for k, v in candidates.items() if align.get(k, {}).get('method') == 'unaligned'}

    # 3) 共享要素 → 世界坐标；按楼层调整洞口；派生要素；各楼层开洞（回到楼层本地坐标）
    def zrange(spans, top_mode):
        return round(elev[spans[0]], 3), round(elev[spans[-1]] + (hgt[spans[-1]] if top_mode == 'ceiling' else 0.0), 3)
    features = []
    for k, f in enumerate(raw_feats):
        lab = f['p']['label']; Mw = align_matrix(align[f['src']]); W = [ap(Mw, p) for p in f['p']['poly']]
        if area(W) < 0: W = W[::-1]
        spans, top_mode = SPAN_OVERRIDE.get(lab, (f['spans'], f['top_mode'])); z0, z1 = zrange(spans, top_mode)
        holes = {fid: (adjust_poly(W, HOLE_ADJUST[(fid, lab)]) if (fid, lab) in HOLE_ADJUST else W) for fid in f['holes_on']}
        adj = {fid: dict(HOLE_ADJUST[(fid, lab)], area_m2=round(abs(area(holes[fid])), 2), polygon_world=r3(holes[fid]))
               for fid in f['holes_on'] if (fid, lab) in HOLE_ADJUST}
        features.append(dict(id='%s-%s' % (f['typ'], lab or k), label=lab, type=f['typ'], source_floor=f['src'],
                             hole_floors=f['holes_on'], span_floors=spans, z_bottom=z0, z_top=z1,
                             area_m2=round(abs(area(W)), 2), polygon_world=r3(W), hole_adjust=adj, _holes=holes))
    for d in DERIVED_FEATURES:
        base = next((f for f in features if f['label'] == d['from_label']), None)
        if base is None or d['from_floor'] not in base['_holes']: print('WARN derived feature skipped:', d['label']); continue
        W = base['_holes'][d['from_floor']]; z0, z1 = zrange(d['span_floors'], d['top'])
        features.append(dict(id='%s-%s' % (d['type'], d['label']), label=d['label'], type=d['type'],
                             source_floor=d['from_floor'], derived_from=base['id'], hole_floors=d['hole_floors'],
                             span_floors=d['span_floors'], z_bottom=z0, z_top=z1, area_m2=round(abs(area(W)), 2),
                             polygon_world=r3(W), hole_adjust={}, _holes={fid: W for fid in d['hole_floors']}))
    slab_holes = collections.defaultdict(list); checks = []
    for f in features:
        for fid, W in f.pop('_holes').items():
            Mi = inv(align_matrix(align[fid])); L = [ap(Mi, p) for p in W]
            slab_holes[fid].append(dict(feature=f['id'], adjusted=fid in f['hole_adjust'], polygon=r3(L)))
            checks.append((fid, f['id']) + hole_check(L, outlines[fid], floors[fid]['zones']))

    # 4) 中轴：优先 PIVOT_OVERRIDE；否则取中庭世界坐标包围盒中心
    if PIVOT_OVERRIDE and isinstance(PIVOT_OVERRIDE[0], str):
        _f0 = next(f for f in features if f['label'] == PIVOT_OVERRIDE[1])
        _c = centroid(_f0['polygon_world'])
        pivot = [round(_c[0], 3), round(_c[1], 3)]; pivot_method = 'feature-centroid:' + PIVOT_OVERRIDE[1]
    elif PIVOT_OVERRIDE:
        pivot = [round(float(PIVOT_OVERRIDE[0]), 3), round(float(PIVOT_OVERRIDE[1]), 3)]
        pivot_method = 'manual-override'
    else:
        piv = [p for f in features if f['type'] == PIVOT_FEATURE_TYPE for p in f['polygon_world']]   # 中庭原始投影（L3 绘制）
        if piv:
            x0, y0, x1, y1 = bbox(piv); pivot = [round((x0+x1)/2, 3), round((y0+y1)/2, 3)]; pivot_method = 'atrium-bbox-center'
        else:
            pts = [ap(align_matrix(align[fid]), p) for fid in outlines if align[fid]['method'] != 'unaligned' for p in outlines[fid]]
            x0, y0, x1, y1 = bbox(pts); pivot = [round((x0+x1)/2, 3), round((y0+y1)/2, 3)]; pivot_method = 'outline-bbox-center'

    out = dict(version=3, units='m', world_frame=REF + ' local (SVG/DXF meters, +x right, +y down in plan)',
               pivot=pivot, pivot_method=pivot_method, candidates=candidates,
               baseline=dict(source_floor=BASELINE[0], polygon_world=r3([ap(align_matrix(align[BASELINE[0]]), p) for p in baseline['poly']])) if baseline else None,
               features=features, floors=[])
    for fid, e, h in FLOORS:
        f = floors[fid]
        out['floors'].append(dict(id=fid, name=fid, elevation=e, height=h, source=f['source'], align=align[fid],
                                  outline=r3(outlines[fid]), slab_holes=slab_holes.get(fid, []), zones=f['zones']))
    js = json.dumps(out, ensure_ascii=False, separators=(',', ':'))
    open(os.path.join(data_dir, 'floors.json'), 'w', encoding='utf-8').write(json.dumps(out, ensure_ascii=False, indent=1))
    open(os.path.join(data_dir, 'floors.js'), 'w', encoding='utf-8').write('window.MALL_DATA=' + js + ';\n')

    # 5) 报告
    print('pivot', pivot, pivot_method)
    for fl in out['floors']:
        bad = [z['id'] for z in fl['zones'] if z['area_m2'] and abs(z['calc_area_m2']-z['area_m2'])/z['area_m2'] > 0.01]
        print('%-3s elev=%5.1f h=%.1f zones=%3d holes=%d align=%s area_mismatch=%s' % (
            fl['id'], fl['elevation'], fl['height'], len(fl['zones']), len(fl['slab_holes']), fl['align'], bad))
    for f in features: print('feature %-30s %-9s area=%7.1f span=%s..%s holes_on=%s adjusted=%s' % (f['id'], f['type'], f['area_m2'], f['z_bottom'], f['z_top'], f['hole_floors'], {k: v['area_m2'] for k, v in f['hole_adjust'].items()}))
    bad = [c for c in checks if c[3] > 0 or c[2] < 1.0]
    print('HOLE CONFLICTS:', bad if bad else 'none')
    print('hole checks (floor, feature, inside_outline, overlap_shops, clearance_m):')
    for c in checks: print('  ', c)
    if candidates: print('candidates (not applied):', candidates)
    print('floors.js bytes', len(js))

if __name__ == '__main__':
    main()
