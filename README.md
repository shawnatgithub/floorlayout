# 四川师大站 TOD 综合体 · 3D 轴测楼层查看器

B1–L5 共 6 层的购物中心轴测楼层查看器：three.js 正交轴测、绕中庭中轴 360° 旋转、
楼层开洞 / 叠放、店铺多选（单击加选、双击取消）、楼层对齐校准。完全离线运行。

## 直接使用（无需安装任何东西）

**双击 `dist\index.html`**，用 Chrome 或 Edge 打开即可（支持断网、支持 `file://` 双击）。

- 旋转：左键拖动；缩放：滚轮；禁止平移（中轴固定在中庭中心）。
- 单击店铺加选（可多选、跨层）；**双击已选中店铺**取消该项；**双击空白处**清空全部；Esc 也可清空。
- 左侧面板：楼层显隐 / 聚焦、楼板 / 店铺 / 线条透明度、层距、预设视角、导出 PNG、按编号搜索、校准模式。
- 其他 Windows 电脑：从本仓库下载 ZIP（Code → Download ZIP），解压后同样双击 `dist\index.html`。

## 目录结构

| 路径 | 说明 |
|---|---|
| `dist/` | **交付物**：index.html + app.js + app.css + data/floors.js，双击即用 |
| `data/` | 构建产物（`floors.js` 由查看器加载；`floors.json`、`align.candidates.json` 供校验） |
| `docs/` | 需求文档 PRD（v1.4）、开发文档（v1.4）、开发计划、效果截图 |
| `tools/build_floors.py` | 数据流水线：解析 SVG → 对齐 → 开洞 → 校验 → 生成 floors.js |
| `viewer-src/` | 查看器源码（ES Module，esbuild 打包为 IIFE） |
| `B1_base.svg … L5_base.svg` | 各层源数据（含内嵌位图，仅构建时使用） |
| `build.bat` | 一键重建（数据 + 前端） |

## 重新构建（修改 SVG 或源码后）

前置：Python 3、Node.js（含 npm）。

```bat
build.bat
```

或手动：

```bat
python tools\build_floors.py
cd viewer-src
npm install        :: 首次
npm run build
```

## 文档

- [需求文档（PRD v1.4）](docs/01_需求文档_PRD.md)
- [开发文档（技术设计 v1.4）](docs/02_开发文档_技术设计.md)
- [开发计划](docs/03_开发计划.md)

## 已知事项

- 首次在 Chrome 打开如遇到缓存问题，按 Ctrl+F5 强制刷新。
- B1 对齐基于示意性 Baseline，位置可能有约 ±3 m 偏差，可在「校准模式」中目视复核（FR-07）。
