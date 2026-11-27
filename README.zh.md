# DSH Market Hub — DSH 社区插件市场标准来源聚合仓库

把 **DSH 1024Store**、**dshfind**、**npm registry 搜索** 与 **人工精选清单** 聚合为一份符合
**DSH Community Market 标准来源契约（manifest 1.0.0 / provider page 1.0.0）** 的只读插件目录。

用户只需要登记一个 manifest URL，就能在 DSH Desktop 的「社区插件市场 → 来源 → 添加标准来源」里
浏览这份聚合目录；Host 会自己按 cursor 扫描完整来源，搜索 / 分类筛选 / 分页全部可用。

- 当前生成规模：**480 条**高质量条目（目标区间 200–600，精选 80 条固定保留：本仓库 35 条 + 研究同事 `research/curated-plugins.json` 57 条，合并去重后）
- 运行期零依赖（server / worker 只用原生能力），构建期只依赖 devDependencies（ajv + ajv-formats）
- 提供三种部署方式：Cloudflare Worker（长期推荐）、本地 `server/preview.mjs` + cloudflared quick tunnel、任意能正确返回 `application/json` 的 HTTPS 静态主机（降级快照）

---

## 线上地址（已实测部署，2026-11-27）

| 用途 | manifest URL | 形态 | 条目 |
| --- | --- | --- | --- |
| **持久来源（推荐，日常用这个）** | `https://dsh-market-hub.netlify.app/catalog-source.json` | Netlify 静态快照 + `_headers` 修正 MIME | 100 条精选 |
| 完整动态目录（示例，本次演示用的临时隧道已停止） | `https://<随机名>.trycloudflare.com/catalog-source.json` | `server/preview.mjs` + cloudflared quick tunnel | 480 条，支持 cursor / q / category |

在 DSH 里的添加方式：**社区插件市场 → 来源 → 添加标准来源 → 粘贴上面的 manifest URL → 添加来源 → 选择此来源**。
添加成功后「发现」页会显示插件卡片，卡片底部保留「来源：DSH Plugin Market Hub」的 provenance。

实测截图（真实 DSH 桌面应用，非模拟）：

![来源已添加并选中](docs/screenshots/03-netlify-source-selected.png)

![Netlify 持久来源的发现页](docs/screenshots/01-netlify-source-discover.png)

> 说明：临时隧道仅用于这次会话内的完整 480 条演示；Netlify 静态快照是长期可用的持久来源。
> 想长期提供 480 条动态目录，按[方式 A](#方式-acloudflare-worker推荐长期可用) 部署 Worker，或在任意
> 支持 `application/json` 的 HTTPS 动态主机上跑 `server/preview.mjs`。

---

## 目录

- [这是什么](#这是什么)
- [线上地址（已实测部署）](#线上地址已实测部署2026-11-27)
- [快速开始（本地 3 分钟）](#快速开始本地-3-分钟)
- [为什么必须用 Worker / 动态服务](#为什么必须用-worker--动态服务)
- [架构](#架构)
- [数据来源与整合策略](#数据来源与整合策略)
- [契约实现要点](#契约实现要点)
- [部署方式](#部署方式)
- [每天自动刷新（已启用）](#每天自动刷新已启用)
- [维护与自动化](#维护与自动化)
- [安全边界](#安全边界)
- [已知限制](#已知限制)
- [仓库结构](#仓库结构)
- [许可与致谢](#许可与致谢)

---

## 这是什么

DSH Community Market 的标准来源模型是「一名用户登记一个 manifest URL，Host 只访问这个来源，
不设默认来源、不做兜底、也不允许来源下发可执行代码」。本仓库做的就是这样一个**来源**：

| 角色 | 本仓库对应实现 |
| --- | --- |
| 来源 manifest | `dist/catalog-source.json`（由 `lib/runtime.mjs` 的 `buildManifest()` 按请求 origin 生成） |
| provider page | `GET /v1/plugins`（`q` / 重复 `category` / `cursor` / `limit`，`application/json; charset=utf-8`） |
| 目录数据 | `dist/catalog.json`（内部目录，含来源统计与打分字段）+ `dist/catalog.mjs`（Worker 打包用内嵌数据） |
| 聚合构建 | `scripts/build.mjs`：抓取 → 归一化 → 去重 → 分类 → 打分挑选 → 生成产物与报告 |
| 契约校验 | `scripts/validate.mjs`：ajv（Draft 2020-12 + format）严格校验 + 业务规则 + Host 扫描行为模拟 |
| 运行时 | `server/preview.mjs`（Node 原生 http）、`worker/index.mjs`（Cloudflare Worker），共用 `lib/runtime.mjs` |

本仓库**只提供目录元数据**：没有安装命令、没有远程图标、没有远程脚本、没有账号体系。
收录不代表安全审核，安装仍由 Host 的 npm latest 复核与用户确认完成。

## 快速开始（本地 3 分钟）

前置：Node.js >= 20（本地走系统代理时需要 Node >= 24 并启用其内置代理支持，见下）。

```bash
git clone <this repo> dsh-market-hub
cd dsh-market-hub
npm install            # 只安装 devDependencies：ajv / ajv-formats

# 构建（需要访问 1024store / dshfind / npm registry）
node scripts/build.mjs --origin https://example.workers.dev

# 校验（schema + 业务规则 + 运行时行为）
node scripts/validate.mjs

# 冒烟测试（会真的启动 preview 服务器并请求它）
npm test

# 本地预览
node server/preview.mjs
# 打开 http://127.0.0.1:8787/ 查看说明页，manifest 在 /catalog-source.json
```

需要系统代理的机器（例如本机 `HTTP_PROXY=http://127.0.0.1:7890`）：

```powershell
# Node 24+ 的内置 fetch 才会读取 HTTP_PROXY / HTTPS_PROXY
$env:NODE_USE_ENV_PROXY = "1"
node scripts/build.mjs
# 或者： node --use-env-proxy scripts/build.mjs
```

### 把它加进 DSH

1. 得到合法的 **https** manifest URL，例如 Worker 部署后的
   `https://dsh-market-hub.<你的子域>.workers.dev/catalog-source.json`；
2. 打开 DSH Desktop → **社区插件市场** → **来源** → **添加标准来源**；
3. 粘贴该 manifest URL，保存后在来源列表里**选中**它（市场不会预选任何来源）；
4. 目录会按 cursor 完整扫描后进入本地索引，随后可以搜索、按分类 OR 筛选、分页浏览。

完整图文步骤与排错表见 [docs/ADDING-SOURCE.zh.md](docs/ADDING-SOURCE.zh.md)。

> 本地 `http://127.0.0.1:8787` 的 manifest 只是调试用：契约要求 endpoint 是标准 443 的 https，
> 生产 Host 会拒绝 http / 自定义端口。需要本地演示请用 cloudflared quick tunnel（见[部署方式](#部署方式)）。

## 为什么必须用 Worker / 动态服务

Host 用受限 HTTP client 抓 manifest 与 page，规则很硬：

- `Content-Type` 必须是 `application/json` 或 `application/*+json`；
- 每个 JSON 响应 <= 2 MiB；最多 3 次**同源** redirect；HTTPS only；禁止 loopback / 私网；
- endpoint 必须是**与 manifest 同源**、标准 443、无 query/fragment、路径以 `/v1/plugins` 结尾；
- Host 发现页会自己扫描完整来源：只发 `cursor` / `limit` 等已声明参数，跟随 `page.nextCursor` 直到结束，
  并要求 `page.total` 与扫描到的条目数一致、扫描期间 `revision` 不变。

**GitHub Pages / `raw.githubusercontent.com` 对无扩展名文件通常返回 `text/plain` 或
`application/octet-stream`，不能自定义 `Content-Type`，也没有动态分页**，因此：

- 直接把这些静态地址当 endpoint，Host 会在 content-type 检查处拒绝；
- 即使换了能改 MIME 的静态主机，`/v1/plugins` 也只是一份固定 JSON，
  无法实现 `q` 搜索、`category` OR 过滤和 cursor 分页。

所以本仓库把「**动态分页 + 检索**」放在两处：Cloudflare Worker（长期）与
`server/preview.mjs`（本地 + 临时隧道）。静态文件只作为**降级快照**（首 50 条、无查询参数），
并提供 `dist/_headers` 供 Cloudflare Pages / Netlify 这类能配置响应头的静态主机使用。

## 架构

```mermaid
flowchart LR
    A[data/sources.json<br/>来源开关与抓取参数] --> B[scripts/build.mjs]
    B -->|串行 + 限速 + 容错| C[1024Store v2 API]
    B --> D[dshfind 标准 page]
    B --> E[npm registry search]
    B --> F[data/curated.json<br/>+ research/curated-plugins.json]
    C --> G[归一化 normalize.mjs]
    D --> G
    E --> G
    F --> G
    G --> H[去重 select.mjs<br/>npm 包名优先 / repository 次之]
    H --> I[分类 + 质量打分 + 来源配额挑选]
    I --> J[dist/catalog.json / catalog.mjs]
    I --> K[dist/catalog-source.json<br/>+ catalog-source.static.json]
    I --> L[dist/v1/plugins<br/>静态降级快照]
    I --> M[BUILD-REPORT.md]
    J --> N[lib/runtime.mjs]
    N --> O[server/preview.mjs]
    N --> P[worker/index.mjs -> Cloudflare]
    Q[DSH Community Market<br/>标准来源 adapter] -->|GET manifest| O
    Q -->|GET /v1/plugins?limit=100&cursor=...| O
    Q -->|GET manifest| P
    Q -->|GET /v1/plugins?...| P
```

三个关键不变量：

1. **同源**：manifest 与 endpoint 由同一个 origin 生成（Worker 用请求 origin；preview 用
   `Host` + `x-forwarded-proto` 或 `CATALOG_ORIGIN`），endpoint 固定为 `<origin>/v1/plugins`；
2. **可完整扫描**：无过滤查询会按 `limit`（Host 用 100）返回分页，`page.total` 始终等于当前过滤条件下的完整匹配数，
   最后一页没有 `nextCursor`；
3. **元数据不可执行**：wire 上只有 schema 允许的字段，`install` 命令、内部打分、来源标记等都不会出现在 provider page 里。

## 数据来源与整合策略

### 来源与抓取参数（见 `data/sources.json`）

| 来源 | 上游 | 抓取方式 | 作用 | 配额 |
| --- | --- | --- | --- | --- |
| `curated` | `data/curated.json` + `research/curated-plugins.json` | 本地文件；对 package 访问 npm `/<pkg>/latest` 刷新版本 | 精选固定条目，始终进入目录 | 固定保留 |
| `1024store` | `https://deepseek1024.com/api/v2/plugins?page=N&limit=200&sort=installs` | 前 4 页 × 200 条 | 质量主来源：带安装量 / star / 更新时间 | 170 |
| `dshfind` | `https://api.dshfind.com/market/v1/plugins?q=...&limit=100&cursor=...` | 6 个关键词 × 1 页（cursor 分页） | 覆盖面补充（不做 2.9 万条全量） | 60 |
| `npm-search` | `https://registry.npmjs.org/-/v1/search` | `keywords:dsh-plugin`、`keywords:deepseek-harness`、`keywords:dsh` 各 250 条 + 官方 `@deepseek-ai/dsh` 查询 | 可 npm 安装的新插件与官方系列 | 90 |
| `dsh-so` | `https://cdn.dsh.so/market/index.json`（format-1 索引，约 15,776 条） | 只留 `install-verified`、排除 `risk-high/critical`，按 stars 取前 400 条候选 | 覆盖面与 star 质量信号 | 45 |
| `dsh-plugin-catalog` | `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`（format-1 索引，约 6,974 条，全 npm） | 按 publishTimestamp 取最新 400 条候选 | npm 可安装子集 | 35 |

所有请求串行、请求间 300 ms 间隔、明确 UA、单请求 20 s 超时 + 2 次重试；
**单源失败不阻塞构建**，错误与耗时写进 `BUILD-REPORT.md`；若最终条目数低于 200（`minItems`），构建以退出码 1 拒绝发布。

### 归一化

- **只从 1024Store 的 `install` 命令里提取身份**：`... add <npm-package>` 得到 npm package，
  `... add github:owner/repo#path:sub/dir` 得到 repository + subdirectory；命令文本一律丢弃，
  与 Host 的「远程命令不是执行权限」边界保持一致。
- npm 查询结果取 `name / description / version / links.repository / links.homepage / license / keywords / publisher`。
- dshfind 的条目本身已接近标准 item，直接做文本清洗与分类映射。
- 所有文本都会去掉控制字符、双向文本控制符与多余空白（schema 的 `plainText` 不允许换行等控制字符），
  repository 身份统一成无凭据、无 query/fragment 的 https 地址。

### 去重

1. 有 **npm package** 的条目按 **package 名**归组；
2. 没有 package 的条目按 **repository 身份**（`https://github.com/owner/repo[#subdirectory]`）归组；
3. 只有「仓库是项目的唯一仓库、且候选集中该仓库只对应一个 package」时，才额外用 repository 根地址吸收
   仅有仓库身份的重复条目（避免把整个 monorepo 的多个插件并成一条）；
4. 合并时精选条目优先作为基底，其余字段取更完整/更有意义的值，统计量取最大值，来源取并集。

当前一次构建：**3077 条归一化候选 → 去重后 2073 条 → 挑选 480 条**（重复丢弃 1004 条，其中精选固定 80 条）。两个 format-1 索引贡献了大量候选，但它们只按配额取高质量子集，不会让目录体积失控。

### 分类

固定 9 个稳定小写 ID：`ui` / `skill` / `memory` / `mcp` / `devtools` /
`integration` / `theme` / `productivity` / `other`。

- 1024Store 的 category 直接映射（`tools/dev -> devtools`、`workflow/session -> productivity`、
  `model/notify -> integration`、`fun -> other` 等）；
- npm / dshfind 条目按名称、关键词、描述推断（MCP、记忆、技能、主题、界面、集成、效率、开发工具）。

### 质量打分与挑选

```text
score = 26*可安装(npm package)
      +  4*有 repository
      + 12*多来源交叉命中
      + 10*log10(1+安装量) + 5*log10(1+star) + 8*log10(1+npm 周下载)
      + 新鲜度(7/30/90 天) + 摘要质量 + 官方加权 + 精选(1000+priority)
```

精选条目固定保留；其余**按来源顺序与配额分配**（1024Store 170 / dshfind 60 / npm 90 / dsh.so 45 / dsh-plugin-catalog 35），每个来源内部按质量分降序挑选，配额用尽后进入下一个来源，仍未满目标时用全局分数补齐。最终总数受 `targetItems=480`、`maxItems=600` 约束。这样既不会全量收录 3 万多条，也保证每个来源都有代表、目录不出现体积失控。

## 契约实现要点

### manifest（`dist/catalog-source.json`）

```json
{
  "manifestVersion": "1.0.0",
  "providerId": "io.github.shenle-geleixiu.dsh-market-hub",
  "name": "DSH Plugin Market Hub",
  "homepage": "https://<origin>/",
  "attribution": { "name": "dsh-market-hub", "url": "https://<origin>/", "notice": "..." },
  "transport": { "kind": "https-json", "endpoint": "https://<origin>/v1/plugins", "method": "GET" },
  "query": { "supported": ["q", "category", "cursor", "limit"], "defaultLimit": 50, "maxLimit": 200, "sorts": [] }
}
```

- `defaultLimit=50`（Host 发现页默认页大小）、`maxLimit=200`（契约上限）；
- 不声明 `sort` / `capability` / `locale`，Host 因此不会发送这些参数；
- 静态降级版 `catalog-source.static.json` 的 `query.supported` 为空数组（静态文件不实现查询能力）。

### provider page（`GET /v1/plugins`）

- 响应头：`Content-Type: application/json; charset=utf-8`、`X-Content-Type-Options: nosniff`；
- 结构：`schemaVersion/generatedAt/revision/items/page`，`items` 只包含契约允许字段；
- `limit`：缺省 50，请求值 > 200 时收窄到 200；
- `q`：大小写不敏感的子串匹配（displayName / name / summary / description / keywords / categories / publisher）；
- `category`：重复参数表示 **OR** 语义；
- `cursor`：`base64url(JSON{v:1,o:offset,f:过滤条件指纹})`，指纹覆盖 q + category + capability（不含 limit），
  过滤条件改变或 cursor 被篡改时返回 400（`invalid-cursor` / `cursor-query-mismatch`）；
- `page.total` 是当前过滤条件下的完整匹配数；还有下一页时返回 `nextCursor`。

### Host 侧兼容性验证

`scripts/validate.mjs` 会：

1. 用 ajv 编译 4 份契约 schema（Draft 2020-12，开启 format assertion），先自检官方 5 个 fixture；
2. 严格校验动态 / 静态 manifest 与静态 page；
3. 对 `dist/catalog.json` 逐 200 条分块再用 provider-page schema 校验全部 480 条，并检查分类、身份归一化、文本、体积；
4. 用 `lib/runtime.mjs` 模拟 Host 发现页：带 `limit=100` 跟随 cursor 完整扫描，逐页校验 schema、
   `total` 一致性、跨页 id 唯一、cursor 不透明性；再验证 q / category / 非法参数等行为。
   当前结果：**7613 项检查全部通过**（含单文件 Worker bundle 的运行时校验）。

开发期我们还用已安装 DSH 里真实的 `dsh-community-market` 契约代码（`parseCatalogSource` /
`standardHttpAdapter.fetch` / `parseCatalogSnapshot`）跑过一轮兼容性检查：
manifest 通过 Host 校验、真实 adapter 完整扫描 5 页 / 480 条 / total 与 revision 一致、`serializeCatalogQuery` 生成的
`q+category+limit` URL 也被正确解析。

Worker 侧用 `npx wrangler deploy --dry-run` 验证过打包：`dist/catalog.mjs` 内嵌目录随 Worker 一起打包，
Total Upload 631.3 KiB（gzip 141.8 KiB），没有额外绑定依赖。

## 部署方式

下面三种主方式都能提供同一个标准来源（Worker 另有一个 Dashboard 单文件变体），区别在于「动态分页能力」与「长期可用性」。

### 方式 A：Cloudflare Worker（推荐，长期可用）

```bash
npm install
node scripts/build.mjs --origin https://example.workers.dev   # origin 只是占位，Worker 会按请求 origin 动态生成
node scripts/validate.mjs

npx wrangler login          # 或 export CLOUDFLARE_API_TOKEN=...
npx wrangler deploy
```

部署后得到 `https://dsh-market-hub.<你的子域>.workers.dev`，要添加的 manifest URL 是：

```text
https://dsh-market-hub.<你的子域>.workers.dev/catalog-source.json
```

Worker 从请求 URL 推导 origin，因此 workers.dev 域名天然满足「endpoint 与 manifest 同源」。
如果用自定义域名，请在 `wrangler.toml` 里配置 `routes` 并通过 `[vars] CATALOG_ORIGIN`
显式指定对外 origin（见 `wrangler.toml` 注释）。

GitHub Actions 自动部署见 `.github/workflows/deploy-worker.yml`，需要仓库 secrets：
`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`。

### 方式 A2：Cloudflare Dashboard 单文件（不本地跑 wrangler）

如果只想在 Cloudflare Dashboard 里粘贴代码部署，构建产物 `dist/worker.bundle.mjs`
（约 532 KiB，零 import / require，入口 `export default createWorkerHandler(catalog)`）可以直接用：

1. Cloudflare Dashboard → Workers & Pages → 选择或新建 Worker；
2. 点 Edit code（Quick Edit），把 `dist/worker.bundle.mjs` 全文粘贴进去；
3. Deploy。部署完成后 manifest URL 为
   `https://<worker>.<subdomain>.workers.dev/catalog-source.json`。

单文件版内嵌了目录数据与全部运行时；更新目录时重新 `npm run build` 并重新粘贴部署即可。
不要手工修改这个文件（每次构建都会重新生成）。

### 方式 B：本地 preview + cloudflared quick tunnel（演示 / 临时）

```bash
node scripts/build.mjs
node server/preview.mjs            # http://127.0.0.1:8787

# 另开一个终端
cloudflared tunnel --url http://127.0.0.1:8787
```

cloudflared 会给出一个 `https://xxxx.trycloudflare.com` 地址。preview 服务器会读取
`x-forwarded-proto` 与 `Host`，自动把 manifest 的 endpoint 生成为
`https://xxxx.trycloudflare.com/v1/plugins`，于是要添加的 manifest URL 是：

```text
https://xxxx.trycloudflare.com/catalog-source.json
```

注意：

- quick tunnel 每次重启域名都会变化，**换域名后需要在市场里重新添加来源**；
- 如果需要固定对外 origin，可设置 `CATALOG_ORIGIN=https://xxxx.trycloudflare.com` 再启动 preview；
- 本机防火墙需允许 cloudflared 访问 127.0.0.1:8787。

### 方式 C：Netlify 静态托管（已实测可用，中国网络友好）

适用于不想维护动态服务、但需要长期稳定 URL 的场景。本仓库当前线上来源
`https://dsh-market-hub.netlify.app/catalog-source.json` 就是这种方式部署的。

```bash
# 1) 生成静态产物（deploy/netlify/）
node scripts/build-netlify.mjs --origin https://<你的站点>.netlify.app --items 100

# 2) 打包 zip（注意文件必须在 zip 根目录）
cd deploy/netlify
# Windows: Compress-Archive -Path catalog-source.json,v1,_headers,index.html -DestinationPath site.zip -Force
# macOS/Linux: zip -r site.zip catalog-source.json v1 _headers index.html

# 3) 上传到 Netlify（两种方式都行）
#    a. 拖动 zip 到 app.netlify.com 首页的 “Drop files to deploy”
#    b. Netlify API：
#       curl -H "Authorization: Bearer <PAT>" -H "Content-Type: application/zip" \
#            --data-binary @site.zip https://api.netlify.com/api/v1/sites/<site_id>/deploys
```

必须注意的三点（都是实测踩过的坑）：

1. **站点要设为公开**：新版 Netlify 手工部署默认是 private（`sso_login: true`），
   Host 匿名请求会失败。用 API `PATCH /api/v1/sites/<id> {"sso_login": false}` 或站点设置里改为公开。
2. **`_headers` 必须给 `/v1/plugins` 设置 `Content-Type: application/json`**（脚本已生成）；
   静态部署无法用扩展名推断 MIME。
3. **静态快照单页条数 ≤ 100**：Host 实现里 `effectiveLimit` 上限是 100
   （`parseCatalogProviderPage` 对 `>100` 直接判非法），因此 `query.supported=[]` +
   `defaultLimit=100`，单页 100 条是安全的静态形态；完整的 480 条需要动态服务。

GitHub Pages / `raw.githubusercontent.com` 仍然不行：无扩展名文件的 MIME 不可控
（`_headers` 只被 Netlify / Cloudflare Pages 识别），Host 会以 content-type 非法拒绝。

### 方式 D：Cloudflare Worker（注意 workers.dev 在中国大陆的可用性）

`dist/worker.bundle.mjs` 是零依赖单文件 Worker，Dashboard 里整段粘贴即可部署。
但如果目标用户在中国大陆直连，`*.workers.dev` 的 DNS 经常被污染（本项目实测解析到境外无关 IP），
DSH Host 的受限 HTTP client 不走系统代理，会直接连不上——这种环境下请优先用方式 C（Netlify）
或用自有域名 + Cloudflare 自定义域名。

## 每天自动刷新（已启用）

本仓库在维护者机器上注册了一个 Windows 计划任务，每天 **12:05** 自动完成：

1. `git pull` 拉取仓库最新代码；
2. `node scripts/build.mjs` 重新抓取上游（1024Store / dshfind / npm / format-1 索引）并重建 480 条目录；
3. `node scripts/build-netlify.mjs` 生成 100 条静态快照 `deploy/netlify/`；
4. `node scripts/validate.mjs` 做契约与业务校验；
5. `node scripts/deploy-netlify.mjs` 通过 Netlify API 发布到 `https://dsh-market-hub.netlify.app`；
6. 有新变化时 `git commit` + `git push` 回 GitHub。

| 组件 | 位置 / 命令 |
| --- | --- |
| 计划任务 | `DSH-Market-Hub-Daily-Refresh`（`schtasks /query /tn DSH-Market-Hub-Daily-Refresh`） |
| 主脚本 | `scripts/automation/daily-refresh.ps1`（参数：`-SkipBuild` / `-SkipDeploy` / `-SkipGit` / `-Origin` / `-Items`） |
| 任务注册 | `scripts/automation/install-task.ps1`（换机器时重跑一次即可） |
| Netlify 部署 | `scripts/deploy-netlify.mjs`（只依赖 Node 内置能力，手写 zip，不需要 CLI） |
| Netlify token | `<repo>/.secrets/netlify-token.txt`（已在 `.gitignore`，本机文件权限请自行收紧；token 选的是“No expiration”） |
| 日志 | `<repo>/logs/refresh-*.log` 与 `%LOCALAPPDATA%\DSHMarketHub\refresh.log` |

手动跑一次：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/automation/daily-refresh.ps1
# 只部署当前 deploy/netlify：
$env:NETLIFY_AUTH_TOKEN = (Get-Content .secrets/netlify-token.txt -Raw).Trim()
node scripts/deploy-netlify.mjs
```

> 注意：Windows 计划任务要求机器在 12:05 处于开机状态才会执行（可以在任务计划程序里勾选“错过计划开始后立即运行”）。
> Netlify token 只存在本机，不入库、不进 CI；如果 token 泄漏，去 Netlify → User settings → Applications → Personal access tokens 撤销即可。

### GitHub Actions（当前被账号计费锁定）

仓库里保留了两条工作流，但**该 GitHub 账号目前被 GitHub 计费锁定**，Actions 任务无法启动
（运行页提示 "The job was not started because your account is locked due to a billing issue"）。
去 GitHub Settings → Billing 处理后即可恢复；恢复后：

- `build-catalog`：每天 03:17 UTC 重建目录、生成 Netlify 快照、校验、提交回仓库；若设置了
  `secrets.NETLIFY_AUTH_TOKEN` 与 `vars.NETLIFY_SITE_ID`，还会自动部署到 Netlify；
- `deploy-worker`：没有 `secrets.CLOUDFLARE_API_TOKEN` 时自动跳过（不会刷失败记录）。

## 维护与自动化

### GitHub Actions

| 工作流 | 触发 | 行为 |
| --- | --- | --- |
| `.github/workflows/build.yml` | 每天定时 + 手动 + 相关文件 push | npm install → node scripts/build.mjs → validate → npm test → 自动提交 `dist/` 与 `BUILD-REPORT.md` |
| `.github/workflows/deploy-worker.yml` | 手动 + worker/dist 相关 push | 构建 + 校验 + cloudflare/wrangler-action 部署到 workers.dev |

需要在仓库 Settings → Variables 里按需设置 `CATALOG_ORIGIN`（默认占位 `https://example.workers.dev`）。

### 常用命令

```bash
node scripts/build.mjs --origin https://catalog.example.com   # 指定 origin
node scripts/build.mjs --offline                              # 用 .cache/last-build.json 重放，不联网
node scripts/build.mjs --target 360                           # 临时改目标条目数
node scripts/validate.mjs
node scripts/build-netlify.mjs --origin https://<site>.netlify.app --items 100   # 生成 Netlify 静态来源
node server/preview.mjs                                       # PORT / CATALOG_ORIGIN / CATALOG_PATH 可配
npm test
```

### 新增 / 停用来源

编辑 `data/sources.json` 的 `enabled`、`quota`、抓取参数即可；未知的 `kind` 会让该来源记录错误但不影响其他来源。
`scripts/build.mjs` 末尾会根据 `minItems` 决定是否以退出码 1 拒绝发布异常目录。

### 更新精选清单

`data/curated.json` 结构（每条至少要有 `package` 或 `repository` 之一）：

```json
{
  "items": [
    {
      "name": "dsh-mcp-manager",
      "displayName": "MCP 服务器管理器",
      "summary": "一句话中文简介",
      "categories": ["mcp", "devtools"],
      "package": { "registry": "npm", "name": "@deepseek-ai/dsh-mcp-manager" },
      "repository": { "url": "https://github.com/deepseek-ai/deepseek-harness", "subdirectory": "packages/mcp/mcp-manager" },
      "priority": 95,
      "featured": true
    }
  ]
}
```

研究同事维护的 `research/curated-plugins.json` 如果存在会自动合并（同样接受数组或 `{items:[...]}`，
字段名支持 `package` / `npm` / `packageName` 与 `repository` / `repo` / `repositoryUrl` 等等价写法），
文件不存在时构建会打印「跳过」并继续。

### 本地校验 Host 兼容性的思路

`scripts/validate.mjs` 已经模拟了 Host 的扫描行为；如果要更进一步，可以把已安装 DSH 中
`node_modules/dsh-community-market` 的 `lib/contracts` 与 `lib/adapters/standard-http.js` 直接 import 到
一个临时脚本里，用 `parseCatalogSource` / `parseCatalogProviderPage` / `standardHttpAdapter.fetch`
（把 `context.http.getJson` 映射到本地运行时）跑一遍。我们在开发期用这种方式验证过 480 条完整扫描通过。

## 安全边界

- 只提供目录元数据：wire 上没有 install command、没有 shell 片段、没有 HTML、没有远程媒体 URL、没有可执行映射；
- 所有远程字符串都按不可信纯文本清洗（控制字符 / 双向文本控制符 / 超长截断），schema 的 `additionalProperties: false` 拒绝未知字段；
- `install` 命令只在构建期用于提取 npm 包名或 GitHub 路径身份，随即丢弃；
- 来源不保存任何用户数据、不收集账号、不需要鉴权；
- **收录不等于安全审核**：目录只说明「上游数据源声明了这些插件」，安装仍由 Host 的 npm latest 复核、一次性确认与用户操作完成；
- manifest 与 endpoint 必须同源且 https，这是契约要求，也避免来源把请求引向第三方域。

## 已知限制

1. **GitHub Pages / raw.githubusercontent 不能直接当 endpoint**：无扩展名文件 MIME 为 `text/plain` 或
   `application/octet-stream`，Host 只接受 JSON media type；而且静态文件没有 cursor 分页与检索能力。
   需要在静态主机上用 `_headers`（Netlify / Cloudflare Pages）修正 MIME，见方式 C。
2. **静态降级只含单页**：`dist/v1/plugins` / `deploy/netlify/v1/plugins` 是快照；且 Host 实现的
   `effectiveLimit` 上限是 **100**（schema 允许 200，但实现会对 >100 直接拒绝），所以静态来源
   请用 `query.supported=[]` + `defaultLimit=100`，单页最多 100 条。完整 480 条必须用动态服务。
2.1 **workers.dev 在中国大陆不可直达**：实测 `*.workers.dev` 域名 DNS 被污染、TLS 连不上，
   Host 不走系统代理；这种网络下请用 Netlify 静态来源或自有域名。
3. **不做上游全量抓取**：dshfind 约 2.9 万条、1024Store 约 1.4 万条、npm 搜索 1.7 万+、dsh.so 索引约 1.58 万条、dsh-plugin-catalog 索引约 6,974 条，
   本仓库按安装量 / star / 搜索排名 / 关键词定向取样后聚合，目标 200–600 条；这是刻意的体积与可用性取舍。
4. **上游字段可能变化**：1024Store v2、dshfind 标准 page、npm search 都是外部 API；
   任一来源失败只会在报告里记为 failed / partial，目录仍能从其他来源生成，但条目会变少。
5. **上游数据时效**：CI 每天重建；Worker 需要在构建后重新 deploy 才会更新内嵌目录（build.yml 只更新 dist，
   deploy-worker.yml 会在 dist 变更后部署）。
6. **契约版本**：本仓库实现 manifest 1.0.0 / provider page 1.0.0。Host 若升级 major 版本，需要同步 `contract/` 下的 schema。
7. **npm latest 刷新**：精选条目的 `latestVersion` / `license` 会访问 npm registry 刷新，失败时保留精选文件里的静态值。

## 仓库结构

```text
dsh-market-hub/
├── LICENSE                       # MIT
├── README.zh.md                  # 本文件（主文档）
├── README.md                     # 简短入口
├── BUILD-REPORT.md               # 构建统计（自动生成）
├── package.json                  # type=module；scripts: build/validate/serve/test
├── wrangler.toml                 # Cloudflare Worker 配置
├── .github/workflows/
│   ├── build.yml                 # 定时重建 + 校验 + 提交 dist
│   └── deploy-worker.yml         # cloudflare/wrangler-action 部署
├── contract/
│   ├── schemas/                  # 4 份官方 v1 JSON Schema（原样复制）
│   └── examples/                 # 5 个官方 fixture（用于自检）
├── data/
│   ├── sources.json              # 聚合源开关 / 抓取参数 / 配额
│   └── curated.json              # 本仓库精选 35 条（与 research 57 条合并去重后固定 80 条）
├── lib/runtime.mjs               # 纯函数运行时：manifest / cursor / page / HTML
├── scripts/
│   ├── build.mjs                 # 抓取 + 归一化 + 去重 + 分类 + 生成 dist
│   ├── build-worker.mjs          # 生成 Cloudflare Dashboard 单文件 dist/worker.bundle.mjs
│   ├── validate.mjs              # ajv schema + 业务规则 + 运行时行为校验
│   └── lib/{util,fetch,normalize,select}.mjs
├── server/preview.mjs            # 零依赖 Node http 预览服务
├── worker/index.mjs              # Cloudflare Worker（与 preview 等价）
├── test/smoke.test.mjs           # node --test 端到端冒烟测试
├── docs/ADDING-SOURCE.zh.md      # 添加到 DSH 的逐步教程 + 排错表
└── dist/                         # 构建产物（提交到仓库）
    ├── catalog.json              # 完整内部目录（480 条）
    ├── catalog.mjs               # Worker 打包用内嵌目录
    ├── catalog-source.json       # 动态标准来源 manifest
    ├── catalog-source.static.json# 静态降级 manifest
    ├── v1/plugins                # 静态降级 provider page（首 50 条）
    ├── worker.bundle.mjs         # Cloudflare Dashboard 单文件 Worker（零 import，约 532 KiB）
    └── _headers                  # 静态主机的 Content-Type 配置
```

`research/` 目录由研究同事维护（原始数据与 `curated-plugins.json`），不属于本仓库构建代码。

## 许可与致谢

- 本仓库代码与文档：MIT（见 `LICENSE`）。
- `contract/schemas/` 与 `contract/examples/` 复制自已安装的 DSH Community Market 契约包
  （`dsh-community-market`，MIT），用于保证与 Host 的互操作；schema 的权威定义仍以 Host 发布版本为准。
- 目录元数据版权归各自上游来源（DSH 1024Store、dshfind、npm 包维护者）所有。