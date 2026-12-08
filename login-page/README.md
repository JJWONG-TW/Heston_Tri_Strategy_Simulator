# 登入頁：流體 × 長虹玻璃背景

React + WebGL fragment shader 製作的登入頁背景，不依賴任何 3D 函式庫。

```bash
cd login-page
npm install
npm run dev        # http://localhost:5173
npm run build      # 型別檢查 + 打包到 dist/
```

示範頁的除錯參數：`?seed=42` 固定構圖；`?swgl` 允許軟體 WebGL（無頭瀏覽器截圖用）。

## 使用方式

```tsx
import { FluidGlassBackground } from './fluid-glass';

const logoRef = useRef<HTMLAnchorElement>(null);
const footerRef = useRef<HTMLElement>(null);

<FluidGlassBackground logoRef={logoRef} footerRef={footerRef} />
<div style={{ position: 'relative', zIndex: 1 }}>…頁面內容…</div>
```

| Prop | 預設 | 說明 |
| --- | --- | --- |
| `strips` | `12` | 等寬直向玻璃條數 |
| `fps` | `30` | 目標幀率，與螢幕更新率（60/75/120/144 Hz）無關 |
| `logoRef` | 24px 處 260×72 區塊 | 量測此元素並固定壓暗其周圍 |
| `footerRef` | 底部 140px | 量測此元素頂端，以下整條壓暗 |
| `fallbackColor` | `#0a2150` | WebGL 啟動前與不可用時的單一顏色 |
| `seed` | 每次掛載隨機 | 固定玻璃錯位與流體起始狀態 |
| `allowSoftwareRendering` | `false` | 是否允許在 CPU 軟體 WebGL 上執行 |

## 架構

`src/fluid-glass/`

- `shaders.ts`：兩個 pass 的 GLSL（ES 1.00，WebGL1/2 皆可用）
- `renderer.ts`：與框架無關的 WebGL 渲染器（資源、尺寸、uniform、運動模型）
- `FluidGlassBackground.tsx`：React 外殼，負責 30fps 迴圈、ResizeObserver、`prefers-reduced-motion`、context lost/restored 與回退

**Pass 1：流體**（低解析度離屏紋理，CSS 尺寸 × 0.5，最長邊 ≤ 1024；水平方向留白，讓玻璃可取樣到畫面外）

三層 3D simplex FBM，以兩階段 domain warping 串接：

```
q = fbm(p + O₁)            // 第一層
r = fbm(p + 1.5·q + O₂)    // 第二層（第一次扭曲）
f = fbm(p + 1.8·r + O₃)    // 第三層（第二次扭曲）
```

第三維是「原地演變」軸。配色只用藍色色帶（每個色標都是 b ≥ g ≥ r），再乘上以右上角為光源的大範圍亮度，形成右上亮、左下暗。

**運動模型**：每層的位移 `Oₖ` 沿著 3D 噪聲空間中的一個巨大圓周等速前進，在 CPU 以雙精度計算。
一圈要 21–39 小時，因此肉眼看到的是持續、等速的滑移，沒有折返；三層角速度彼此不可公約（半徑含 √2 與 φ），整體狀態不會循環；位移有界，所以頁面開多久 shader 精度都不會劣化。
內層經兩次扭曲會被放大，所以速度最慢。

**Pass 2：長虹玻璃**（全解析度，每像素只取樣一次紋理）

- 12 條等寬玻璃，每條有獨立的水平取樣偏移（黃金比例序列加抖動：不規則，但相鄰兩條一定錯開）
- 條內以圓柱透鏡斜率做水平壓縮，形成折射錯位
- 克制的明暗：右側迎光微亮、溝槽微暗、上方略亮
- 細邊高光：每條左緣約 1 CSS px 的亮線、右緣暗溝；強度隨亮度與右上光源變化
- 固定壓暗：Logo 區（圓角矩形 SDF，170px 羽化）與底部文案區，先整體壓暗，再對線性亮度設硬上限，流動的亮色永遠進不了這兩區
- 三角分佈 dither，避免深藍色帶狀斷層

## 行為

| 情境 | 行為 |
| --- | --- |
| 一般 | 約 30fps；分頁隱藏時暫停，回來不會跳格（每步最多前進 0.1 秒） |
| `prefers-reduced-motion: reduce` | 只畫一張靜態畫面，尺寸改變時重畫；執行中切換會凍結於當下 |
| 尺寸 / DPR 改變 | ResizeObserver 與 `resize` 事件觸發立即重繪（DPR 上限 2） |
| 沒有 WebGL、shader 編譯失敗、軟體渲染器 | 顯示 `fallbackColor` 單一顏色 |
| WebGL context lost | 先退回單色，restore 後重建資源再淡入 |

## 驗證結果（無頭 Chromium + SwiftShader）

- 60 Hz 的 rAF 下實測 30.0 fps；reduced-motion 時 2.5 秒內 0 次重繪，畫面逐像素不變
- 4 種 seed × 13 個時間點（0–6 小時）：Logo 區最亮的線性亮度 0.012、底部 0.009，相當於白字對比 ≥ 17:1；所有像素都是 b ≥ g ≥ r
- 4 小時流體序列：與 t=0 的形狀相關在 5 秒 0.88 → 20 秒 0.32 → 2 分鐘約 0；前 20 秒單調遞減（無往返）；任兩幀相隔 ≥ 10 分鐘時，形狀相關最大 0.27（無短週期重複）
- `--disable-webgl` 與預設的軟體 WebGL 都正確退回 `#0a2150`
