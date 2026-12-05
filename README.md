# Earth · 项目地球

一个放项目用的数字地球：快、顺手、不追求写实。地球表面刻意做得安静、接近单色，
屏幕上唯一有颜色的东西就是项目。

A digital earth for placing and finding projects around the world: fast, fluid, and
deliberately quiet, so that the projects are the only saturated thing on screen.

## 运行 / Run

需要 Node 24+。

```bash
npm install
npm run dev        # http://localhost:5173
```

```bash
npm run build      # 类型检查 + 生产构建到 dist/
npm test           # 单元测试
npm run basemap    # 从 Natural Earth 重新生成本地底图（public/base）
```

## 现在有什么 / What is in the base

- **地球**：MapLibre GL JS 的球面投影，拖动旋转、滚轮 / 触控板 / 双指缩放、惯性。
- **底图完全本地**：海岸线、国界、湖泊、国家与城市中文标注都来自 Natural Earth，打包在
  `public/base/`，不请求任何外部瓦片或字体，离线可用。首屏只加载全球视图需要的约 0.7 MB，
  更精细的 1:10m 数据在首帧之后后台加载。
- **项目**：全部由 GPU 图层绘制（不是 DOM 标记），自动聚合；10 个和 10 万个项目的每帧开销
  基本一样。点击聚合圈会放大，放到最大仍重叠的项目以列表弹出。
- **界面**：搜索（中文 / 英文 / 城市 / 国家）、按国家分组的项目列表、按状态筛选、项目详情面板、
  深色 / 浅色主题、窄屏（手机）布局。
- **快捷键**：`⌘K` 或 `/` 搜索，`Esc` 逐层关闭，`H` 回到全球视图，`N` 正北朝上，`+` `-` 缩放。

压力测试：在地址后加 `?stress=20k`（或 `100k`、`1m`）会生成对应数量的合成项目。

## 接入自己的项目 / Bring your own projects

示例数据是虚构的，在 `src/data/sample-projects.ts`。数据契约在 `src/data/project.ts`：

```ts
interface Project {
  id: string;
  name: {zh: string; en?: string};
  position: [lng, lat];
  status: 'active' | 'planning' | 'paused' | 'done' | 'risk';
  category?: string;
  country?: string;      // ISO 3166-1 alpha-2
  city?: string;
  weight?: number;       // 投资规模，决定标记大小
  updatedAt?: string;
  summary?: string;
  meta?: Record<string, string | number>;
}
```

实现一个 `ProjectSource`（`load()`，可选的 `subscribe()` 实时更新），在 `src/data/source.ts`
里替换示例数据源即可。

## 结构 / Layout

```
src/globe/     引擎：GlobeEngine（对 MapLibre 的封装，界面只和它对话）、样式、相机数学、主题
src/data/      项目契约、示例与合成数据、搜索、分组、格式化
src/state/     zustand 状态、数据馈送
src/ui/        React 界面
scripts/       底图生成脚本
public/base/   生成好的底图数据
tests/         单元测试
```

## 说明 / Notes

- 缩放上限是城市级别（没有街道）。街道级在线瓦片是自然的下一步，目前刻意没有接。
- 边界画法默认采用中立的事实画法，争议线为虚线；可用
  `npm run basemap -- --worldview=cn` 等按指定视角重新生成。
- 底图数据来自 [Natural Earth](https://www.naturalearthdata.com/)（公有领域）。

## 版权 / Copyright

Copyright © 2026 Multiplicity LLC. All rights reserved. 详见 [LICENSE](LICENSE)。
