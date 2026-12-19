# ENCORE · 补碟电台

一个围绕 Album of the Year（AOTY）与地下音乐场景设计的随机专辑网页：按年代、年份、曲风、口碑与 Must Hear 调频，再随机抽一张决定今天听什么。

视觉以 deadAir 厂牌官网带来的广播、档案与信号接收气质为方向：暖灰纸面、细点阵、若隐若现的电线、等宽终端小字、少量红色信号点和黑白唱片舞台；彩色只留给真正被抽出的专辑封面。界面、纹理与生成式备用封面均为本项目原创，没有复制 deadAir 的图片或代码。

## 运行

需要 Node.js 18 或更高版本。实时频道与封面代理需要运行本地 Node 服务，不能只双击 `index.html`。

```bash
npm start
```

打开 `http://127.0.0.1:4173`。

## 长期保存与零 Key 部署

### 本地完整版

- 整个项目目录就是一份完整备份，包含页面、服务端脚本、`data.js` 和 `covers/`
- 不配置任何 API Key 也能运行
- 收藏、已听和抽取历史是浏览器本地数据，可在“我的收藏夹”底部使用“导出记录 / 导入记录”迁移；备份会包含对应专辑快照

### 免费静态版

```bash
npm run build:static
```

- 生成 `dist/`，约 60–70 MB，包含烘焙后的 LIVE 快照与本地封面
- 纯静态、无 Node 服务、无 API Key，可直接部署到 GitHub Pages、Cloudflare Pages 或 Vercel
- 如果选择公开仓库 + GitHub Pages：在仓库 Settings → Pages 选择 GitHub Actions，再手动运行一次 `pages.yml`；默认推荐私有仓库 + Cloudflare Pages 的免费自动方案
- 静态版不再调用 `/api/live` 或 Topsters 代理；已有本地封面与 iTunes 客户端匹配继续工作，其余使用生成封面兜底
- 定时快照属于“每天更新”，不是 30 分钟实时；需要实时版时仍运行本地完整版或部署 `server.mjs`

### 推荐的零成本部署：私有仓库 + Cloudflare Pages

1. 把项目放进私有 GitHub 仓库
2. Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git
3. Build command 填 `npm run build:static`，Output directory 填 `dist`，Node 版本设 `22`
4. 部署后使用免费 `*.pages.dev` 子域名与 HTTPS
5. Cloudflare Pages → Settings → Builds & deployments → Deploy hooks 新建 Hook
6. GitHub 仓库 Settings → Secrets and variables → Actions 新建 `CLOUDFLARE_DEPLOY_HOOK`，值填 Hook URL
7. `.github/workflows/cloudflare-rebuild.yml` 会每天定时触发重建；也可在 Actions 里手动运行

Cloudflare 免费套餐负责托管，GitHub 私有仓库负责保存源码和封面，浏览器 `localStorage` 负责个人记录，因此不需要数据库、服务器或付费 API。若不想配置 Deploy Hook，也可以本地运行 `npm run build:static`，把 `dist/` 直接拖到 Cloudflare Pages 手动上传。

## 统一曲库

所有来源直接进入**同一个随机池**，不再要求先选频道。`LIVE`、`SIGNAL+` 与 AOTY 只作为卡片上的来源标记；年份、曲风、细分风格与艺人搜索全部作用于合并后的总池。当前合并结果约 **7,380 张**，随实时源变化。

### LIVE 当年新发行

- 每次打开页面会请求 `/api/live`，服务端缓存 30 分钟
- Apple Music：当前 Apple Marketing RSS 热门专辑中属于当年的发行
- MusicBrainz：当年且带有 shoegaze、hyperpop、digicore、art pop、experimental hip hop、ambient、electronic、slowcore、cloud rap 等标签的专辑
- 结果保存在浏览器 `localStorage` 作为离线缓存；刷新后当前抽中专辑和封面不会回到空白
- 这是可用的实时新作层，但不是“全球本年度每一张发行”的完整索引；AOTY 与 Apple 均没有开放的全量实时目录

### SIGNAL+ 地下片库

- 独立整理的 2026 地下与周边场景补充层
- 包含 deadAir 官方 27 张目录、digicore / hyperpop、实验流行、另类说唱、shoegaze / nu-gaze、slowcore、日韩另类流行等
- 477 张标记为 SIGNAL+ 的唱片，其中 434 张为新加入
- 每张新增或升级唱片都有本地封面，不依赖临时外链

### AOTY 年度榜

- 6,702 张 AOTY Top 100 per year 快照，覆盖 1955—2024

## 功能

- 合并实时新作、地下片库与历史年度榜，不设频道门槛
- 年代快选、1955—当年双滑杆
- 15 个曲风大类按钮 + 独立的歌手 / 艺人搜索框，例如搜索 `Jane Remover` 会直接锁定她的 5 张专辑
- 英文、中文或带变音符号的歌手名均可搜索，回车确认、方向键选择、Esc 关闭
- 键盘上下选择联想、回车确认、Esc 关闭
- AOTY 用户均分下限、Must Hear、跳过已听、本轮不重复
- 随机抽取动画、AOTY 原站链接、iTunes 30 秒试听、Apple Music 链接
- 收藏、已听、抽取历史三个本机片单
- 补听笔记：1–5 星评分与 600 字短记，保存后自动标为已听，可在“已听”列表查看
- 分享抽中结果：生成 1080×1350 的 deadAir 风格分享图，支持下载 PNG、复制文案和系统分享
- 记录导出 / 导入 JSON 备份，备份内含专辑快照与补听笔记，可在另一个浏览器或域名恢复
- 记住上次抽中的专辑；桌面与手机响应式布局

## 封面链路

按以下顺序保证封面不空白：

1. SIGNAL+：项目内 `covers/` 的本地封面
2. 在线匹配：iTunes Search API 封面
3. 备用来源：Topsters 的 Last.fm 搜索接口与图片代理，再由 Topsters 代理查询 Deezer 封面
4. LIVE 封面：Apple 官方图 / Cover Art Archive（经代理）
5. 全部失败时：原创黑白广播档案生成封面，不显示空框

Topsters 的搜索 API 只允许其官网跨域调用，且 Last.fm / Deezer 直连在部分网络会超时，因此本项目通过 `server.mjs` 的 `/api/topsters-cover` 与 `/api/image-proxy` 在服务端取图、代理并缓存。

### 开发者修正错误封面

封面是开发侧数据，不需要访客自己修改。确认专辑 ID 后执行：

```bash
npm run album:find -- "艺人名或专辑名"
node scripts/set-cover-override.mjs <专辑ID> "正确封面图片路径"
```

脚本会：

1. 把图片复制到 `covers/manual/<专辑ID>.<扩展名>`
2. 更新 `cover-overrides.js`
3. 页面加载时自动用该图片覆盖原封面
4. 待补/已听列表、补听笔记、分享图和静态构建都会使用修正后的封面

取消修正：

```bash
node scripts/set-cover-override.mjs <专辑ID> --remove
```

修改后执行 `npm run build:static`，再把新生成的静态包上传到 Worker。建议使用 `1000×1000` 或更大的正方形图片。

## 数据说明

- AOTY 官网没有面向公众的开放 API，并会通过 Cloudflare 验证；AOTY 部分是可核对的公开数据快照，不冒充实时同步
- 新增与实时条目不伪造 AOTY 分数：没有评分时显示 `SIGNAL+` 或 `LIVE / NEW`
- 所有评分与资料版权归 AOTY、Apple、MusicBrainz、Topsters、Last.fm 及各原始权利人所有
- 本项目是非官方独立工具，与上述平台无隶属关系
- 完整边界见 [DATA-NOTICE.md](./DATA-NOTICE.md)：个人非盈利使用，不转售数据或封面，收到权利人通知时移除对应内容

## 文件

- `index.html`：页面结构
- `styles.css`：视觉、搜索联想与响应式布局
- `app.js`：筛选、实时合并、封面回退、试听与本地持久化
- `data.js`：AOTY 快照与 SIGNAL+ 片库
- `covers/`：SIGNAL+ 本地封面
- `texture.svg`：原创纸面点阵与电线纹理
- `server.mjs`：零依赖静态服务器、LIVE 聚合与封面代理
- `scripts/build-static.mjs`：零 Key 静态快照构建器
- `dist/`：可直接部署的静态页面与本地封面
- `.github/workflows/pages.yml`：可选 GitHub Pages 手动构建与部署（建议公开仓库时使用）
- `.github/workflows/cloudflare-rebuild.yml`：Cloudflare Pages 每日 Deploy Hook 触发器
- `DATA-NOTICE.md`：数据来源与非盈利使用声明

## 检查

```bash
npm run check
```
