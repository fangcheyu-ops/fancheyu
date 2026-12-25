# PhotoGlobe — 3D 卫星地球与液态玻璃摄影作品集

[![Release](https://img.shields.io/github/v/release/fangcheyu-ops/fancheyu?style=flat-square&color=38bdf8&label=Release)](https://github.com/fangcheyu-ops/fancheyu/releases)
[![Downloads](https://img.shields.io/github/downloads/fangcheyu-ops/fancheyu/total?style=flat-square&color=22c55e&label=Downloads)](https://github.com/fangcheyu-ops/fancheyu/releases)
[![Stars](https://img.shields.io/github/stars/fangcheyu-ops/fancheyu?style=flat-square&color=f59e0b)](https://github.com/fangcheyu-ops/fancheyu/stargazers)
[![License](https://img.shields.io/github/license/fangcheyu-ops/fancheyu?style=flat-square&color=6366f1)](./LICENSE)

一个面向摄影师的轻量级动态摄影作品集系统，支持**按拍摄时间与地点归档**、**2.5D 视差雪山封面**、**可旋转 3D 卫星足迹地球**、**3D 液态玻璃画廊与灯箱**、**内置「旅行工坊」地图海报/小票/拼贴/真实 3D 立体浮岛创作台**、**手机端直接上传照片**，以及 **Cloudflare Pages + D1 + KV 零成本免费部署**。

> 本开源仓库仅包含纯净程序代码与 AI 占位封面层，**不含任何个人摄影作品、数据库或密钥**。克隆后可使用内置脚本一键生成演示图片体验完整效果。

---

## 核心特性

- **2.5D 深度视差封面**：三层视差背景 + 冰晶粒子动效，支持桌面鼠标与移动端陀螺仪/滚动响应。
- **3D 卫星足迹地球**：基于 MapLibre GL，自动按相册聚合 GPS 地标（每个相册一个聚合图钉），点击即可抽屉浏览并进入相册。
- **3D 液态玻璃画廊**：进入相册支持螺旋（Helix）/ 球面（Sphere）/ 圆柱（Cylinder）3D 浏览与瀑布流网格切换。
- **液态玻璃灯箱（Lightbox）**：居中高清大图 + 左右相邻照片液态模糊预览 + 纯图模式 + 防保存保护。
- **旅行工坊（Photo Atlas Studio，`/atlas`）**：
  - 自动读取站内所有已发布相册与坐标，智能生成**年度旅行足迹总览**、**连续多地环线**、**单相册画报**，并支持**自定义任意月份组合总结**（如勾选 `9月 + 10月` 一键合成阶段旅行总结）。
  - 支持五大出片形态且**不设目的地数量上限**：**路线海报（POSTER）**、**热敏纸旅程小票（RECEIPT）**、**自适应杂志照片拼贴（COLLAGE）**、**真实 AWS Terrarium 高程 + 实景卫星 3D 立体浮岛（ISLAND）**、**动态路线回放（VIDEO）**。
  - **移动端上下分屏实时预览**：手机端底部停靠式「相册站点 / 案例模板 / 风格排版」工作台，无遮罩不模糊，调参切模板上方画布即时生效；访客可全功能交互预览，登录 `/admin` 后解锁高清海报与视频导出。
- **本地批量导入 & 手机端直传**：
  - 本地命令行 `photo_sync.py` 批量读取文件夹、自动提取 EXIF 时间与 GPS、同文件夹共享 GPS 并生成 WebP 多尺寸缩略图。
  - 云端支持访问隐藏后台 `/admin`，直接在手机浏览器内本地压缩、解析 EXIF 并上传至 Cloudflare D1 + KV。
- **PWA 手机类 App 体验**：内置 Web App Manifest、桌面图标与 Service Worker 智能缓存，支持 iOS/Android 一键添加到主屏幕全屏运行。
- **零成本云端托管**：提供一键导出与增量上传脚本，免费托管到 Cloudflare Pages（自带全球 CDN 与 HTTPS）。

---

## 快速本地体验（3 步跑通）

### 1. 安装依赖（Python 3.10+）

```bash
pip install -r requirements.txt
```

### 2. 复制配置文件

```bash
cp .env.example .env
```

按需修改 `.env` 中的 `SITE_TITLE`、`SITE_SUBTITLE` 和 `ADMIN_PASSWORD`。

### 3. 生成演示相册并启动

```bash
python generate_demo_photos.py
python run.py
```

打开浏览器访问 `http://127.0.0.1:8080` 即可预览完整效果，访问 `http://127.0.0.1:8080/admin` 进入管理后台。

---

## 导入你自己的照片

将照片按地点/主题放入子文件夹（如 `./my_photos/长白山/`、`./my_photos/青海湖/`），然后执行：

```bash
python photo_sync.py ./my_photos
```

脚本会自动：
1. 读取 EXIF 拍摄时间与经纬度（同文件夹无 GPS 照片自动共享该文件夹坐标）；
2. 生成 LQIP 极速模糊占位图、`560px` 缩略图与 `1280px` 高清浏览图；
3. 写入本地 SQLite 数据库（`data/gallery.db`）和 `storage/` 目录。

---

## 免费部署到 Cloudflare（Pages + D1 + KV）

1. 在 Cloudflare 控制台创建一个 API Token（具备 `Cloudflare Pages: Edit`、`D1: Edit`、`Workers KV Storage: Edit` 权限）。
2. 将 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_PAGES_PROJECT`、`CLOUDFLARE_API_TOKEN` 填入 `.env`。
3. 首次初始化云端 D1 数据库、KV 存储并迁移本地相册：
   ```bash
   python setup_cf_cloud.py
   ```
4. 导出并一键增量部署到 Cloudflare Pages：
   ```bash
   python deploy_cf.py --export
   ```
5. 部署完成后，访问 `https://<你的项目>.pages.dev` 查看作品集，访问 `https://<你的项目>.pages.dev/admin` 可在手机端随时上传新照片（建议在 Cloudflare Pages 后台环境变量中重新设置强密码 `ADMIN_PASSWORD`）。

---

## 项目结构

```text
├── app/                     # 本地 FastAPI 后端、SQLite 与图像处理
├── cloudflare/              # Cloudflare Pages Worker (_worker.js & _routes.json)
├── web/                     # 原生前端（2.5D 视差、3D 地球、3D 画廊、灯箱、手机管理后台）
│   └── atlas-app/           # 「旅行工坊」轻量级独立编译包（按需加载，不影响首页首屏速度）
├── run.py                   # 本地服务启动入口
├── photo_sync.py            # 本地批量扫描/压缩/导入 CLI
├── generate_demo_photos.py  # 演示照片生成脚本
├── export_static.py         # 静态生产包导出工具
├── setup_cf_cloud.py        # Cloudflare D1/KV 一键初始化与迁移工具
├── deploy_cf.py             # Cloudflare Pages 增量并发部署工具
├── .env.example             # 环境变量模板
└── requirements.txt         # Python 依赖
```

---

## License

[MIT](./LICENSE)
