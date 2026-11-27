# DSH 插件市场 / 注册表调研（实测）

> 抓取时间：2026-11-27 12:59:10 +08:00 (Asia/Shanghai)
> 调研人：scout-market（DSH 插件生态调研）
> 网络环境：Windows + 本地代理 `http://127.0.0.1:7890`，用 PowerShell `Invoke-WebRequest` / `curl.exe` 直接请求；浏览器抓取用 ego-browser。本目录 `raw/` 保存原始响应（见 `raw/README.md`）。
> 判定口径：**「可直接作为标准来源」= 能被 DSH 官方 `@deepseek-ai/dsh-plugin-market-index` 的 format 1 校验、且是一个可直接配置给 Discover 的 JSON 索引 URL**。其余注明「需适配器」。

## 结论摘要

1. **官方格式只有一个：Plugin Market Index format 1**。DSH 的 `plugin-market` 包把用户配置的 `indexes`（一组 http(s) URL）当作市场来源，用 `parseMarketIndex` 严格校验；官方默认不配置任何索引（`indexes` 默认 `[]`），装好 DSH 后 Discover 页是空的，需要手动添加来源。format-1 文档结构见下文「附：官方 format 1 要点」。
2. **实测可直接当标准来源的现成索引有 3 个（2 份独立数据）**：
   - `https://cdn.dsh.so/market/index.json`（format 1，15,776 条；8,723 条 git 源 + 7,053 条 npm 源；标注 install-verified / risk-low，另有 1,200 条精选榜单 `https://cdn.dsh.so/market/top-rank.json`）
   - `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`（format 1，6,974 条，全部 npm 源；来自 awesome-dsh-plugin，npm CDN 分发，加载快）
   - `https://awesome-dsh-plugin.com/index.json` 与 `https://dshmarket.com/index.json`（同一份文档的镜像，6,972 条）
3. **规模最大的是 dshfind（29,193 条）和 DSH 1024Store（14,226 条）**，但两者都不是 format 1：dshfind 用「来源 manifest + 私有 HTTP API」，1024Store 用「私有 REST API + GitHub awesome 清单」，都要写适配器才能进 Discover。
4. **除官方仓库外，实测到 9 个第三方「市场/目录」站点**（见总表 1–9 行），另有 4 个内容/客户端站（见「参考/内容站」）。其中给出可程序化消费的**结构化全量数据**的有 5 个：dsh.so、awesome-dsh-plugin、dshfind、1024Store、dshbase；dsh-plugin.org 只提供 HTML 目录（28,570 条）；其余 3 个（dshmarket.dev、plugin-dsh.com、dshmarket.com）分别只有 HTML、212 条静态 JSON 或镜像数据。
5. **npm 是最可靠的真实性锚点**：跨 4 组 search 去重后得到 764 个 dsh 相关包，其中 440 个显式带 `dsh-plugin` 关键词，合计周下载约 283.6 万；curated 清单里每个 npm 包都逐个打过 `registry.npmjs.org` 校验（57/57 返回 200，见 `raw/final-npm-status.json`）。

## 总表

| # | 名称 | 站点 / 仓库 | 接入端点（实测） | 接入方式 | 数据规模（实测） | 可直接作标准来源 | 优点 | 缺点 / 风险 | 可信度备注 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **DSH · dsh.so** | https://dsh.so | format-1 索引 `https://cdn.dsh.so/market/index.json`；榜单 `.../top-rank.json`；搜索索引 `https://dsh.so/search-index.json`（v2） | **标准来源 manifest（format 1）** | 索引 15,776 条（git 8,723 / npm 7,053）；站点自称 32,994 条「已测试」；榜单 1,200；16 分类 / 25 标签 / 2 排序键 | ✅ 是 | 官方 format 1 直接可配；自带安装验证（L4/L5）与安全审计标签；git 源覆盖大量未发 npm 的插件 | 站点信任其自家审计；L1–L5 分级不透明；search-index 与 index.json 数量不一致（32,994 vs 15,776） | 2026-11-27 实测 3 个端点均 200，字段与 format 1 对齐；未验证其审计结论本身 |
| 2 | **Awesome DSH Plugin** | https://awesome-dsh-plugin.com ｜ https://github.com/awesome-dsh-plugin/awesome-dsh-plugin | 目录 `.../plugins.json`（13,445 条）；format-1 索引 `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`（6,974 条）；镜像 `.../index.json`、`https://dshmarket.com/index.json` | **标准来源 manifest（format 1，经 npm CDN 分发）** + 自定义目录 JSON + GitHub 清单 | 目录 13,445；索引 6,974（全 npm）；README 列表 13,471 行；23 分类 | ✅ 是（用 index.json） | 索引即 npm 包（`dsh-plugin-catalog` / `dsh-plugin-updates`）随 npm 发版，CDN 快、有版本号；README 有中文版；数据字段含 stars/downloads/能力声明 | 只有发到 npm 的子集进索引（6,974/13,445）；分类体系是自定的 23 类（与官方 Discover 的 16 类不同） | 2026-11-27 实测；索引 format=1 且字段齐全，可被官方校验器接受的把握较高（本地未跑官方校验器） |
| 3 | **DSH 1024Store** | https://deepseek1024.com ｜ https://github.com/imsai-sh/dsh-1024store | `https://deepseek1024.com/api/v2/plugins?page=1&limit=200`（另 v1 `/api/v1/plugins`、`/api/v1/registry`、`/api/v1/plugins/search`；公开 API 子域 `api.deepseek1024.com/v1/plugins/search`） | **私有 REST API** + **GitHub awesome 清单**（`imsai-sh/awesome-deepseek-harness-plugins`） | catalogTotal 14,226；每页最多 200，共 72 页；11 分类；每页响应含 install 命令、安装量、stars、growth | ❌ 否（需 API 适配器） | 数据字段最全（安装量/首装/重装/失败/增长/星标/最近发布），有中文描述；接口有 APIV1 契约与配额说明；MIT，可自部署 | 不是 format 1；v2 接口未写入公开文档（文档主要描述 v1）；`source: "stale"` 代表 15 分钟 KV 快照；匿名搜索 50 次/日 | 2026-11-27 实测 3 页 600 条；`generatedAt=2026-11-27T04:05:48Z`；字段与安装命令真实可用（1024Store 安装命令样例已核对） |
| 4 | **dshfind** | https://dshfind.com ｜ https://api.dshfind.com | 来源 manifest `https://api.dshfind.com/market/manifest.json`（manifestVersion 1.0.0）；数据 API `https://api.dshfind.com/market/v1/plugins?limit=100`（cursor 分页，max 100） | **来源 manifest + 私有 HTTP API**（自称标准来源格式，但不是官方 format 1） | total 29,193；分页返回 100/页；字段 id/name/displayName/summary/repository/package/categories/latestVersion/updatedAt | ❌ 否（需适配器；manifest 本身不是 format 1） | 数量最大；站点同时提供 DSH 官方文档的中日韩英社区翻译，生态信息全 | manifest.json 描述的 transport/query 协议目前只有它自己实现；无官方背书；分类粒度粗 | 2026-11-27 实测 manifest 200、数据接口 200、cursor 翻页有效（page 参数被忽略） |
| 5 | **dshbase** | https://dshbase.com | 静态 JSON `https://dshbase.com/search-index.json`（15.8MB）；另有 `/api/stats`（返回 `{}`） | 私有静态 JSON | plugins 26,846 条（含 stars/cat/ucs/test/cmd/q）+ 58 篇 blog + 12 个 page | ❌ 否（需转换） | 单文件全量、含安装命令与测试状态字段；站点有教程内容 | 无 manifest/版本号/更新时间；`test` 状态含义不明；/api/stats 为空 | 2026-11-27 实测；20 万级 stars 数值明显失真（如 `rea` 418,694），排序不可信 |
| 6 | **DSH Plugin Hub（dsh-plugin.org）** | https://dsh-plugin.org | 仅 HTML（未发现 JSON API；站点为 Astro 静态页） | **GitHub 清单 / HTML 目录** | 28,570 indexed / 28,569 verified；544K total stars；11 分类 | ❌ 否（需爬 HTML 或找其仓库） | 数量大、按分类浏览、日更、人工审核说法 | 无公开 API；无法程序化分页；审核口径未公开 | 2026-11-27 实测首页 200，仅静态文本 |
| 7 | **dshmarket.dev** | https://dshmarket.dev | 仅 HTML/静态资源（未发现 JSON API） | GitHub 清单 / HTML 目录 | 11,979 条、8 分类；自称数据更新 2026-11-20 | ❌ 否 | 中文安装教程友好；star/最后更新/archived 状态都展示 | 无 API；页面显示「浏览 246 个插件」与总数矛盾，口径不清 | 2026-11-27 实测首页 200；数据时效比别家旧 |
| 8 | **Plugin DSH** | https://plugin-dsh.com | 静态 JSON `https://plugin-dsh.com/data/search.en.json`（另有 zh 版） | 私有静态 JSON（小规模） | 212 条；每条 [name, repo, desc, category, stars, 快照日期, 更新日期, install 命令, owner] | ❌ 否 | 体量小、人工精选、含安装命令 | 量太小；无更新时间字段之外的元数据 | 2026-11-27 实测 JSON 200，可解析 |
| 9 | **dshmarket.com** | https://dshmarket.com ｜ https://github.com/dsh-market/dsh-market | format-1 镜像 `https://dshmarket.com/index.json`（6,972 条，与 awesome 同源）；前端数据 `https://awesome-dsh-plugin.com/plugins.json` | **标准来源 manifest（镜像）** + 内置市场插件（npm `dshmarket`） | 显示 13,445 条目录；索引 6,972 | ✅ 是（镜像 format 1） | 站点 + 插件一体，插件 npm 周下载约 27.6 万；中文界面 | 自建数据不完整（依赖 awesome）；镜像文档可能滞后于源 | 2026-11-27 实测 index.json 与 awesome 同 hash 大小；插件 npm 已验证 |
| 10 | **official：deepseek-ai/deepseek-harness** | https://github.com/deepseek-ai/deepseek-harness | 仓库即来源；npm scope `@deepseek-ai/*`；format 1 规范包 `dsh-plugin-market-index`；市场读取器 `dsh-plugin-market`；安装器 `dsh-plugin-manager` | **官方仓库 / npm 包（不是市场清单）** | npm 搜索 `text=@deepseek-ai/dsh` 的前 250 条全部是官方包（搜索上限截断，实际更多）；插件即仓库里的 `packages/**` | ❌ 不是清单（但它定义标准） | 权威规范与实现；包可逐个安装；官方 bundle 列表由 `dsh-official-bundles` 维护 | 官方没有公共插件注册表 API，也没有默认市场索引 | 2026-11-27 实测 npm 包元数据、`packages/mcp/mcp-manager` 路径、tarball README 与类型定义 |

### 附：参考/内容站（不是注册表，不应作为数据源）

| 站点 | 性质 | 备注 |
|---|---|---|
| https://deepseekagent.io | 「Agent, Plugins & Free API Credits」落地页/内容站 | 无结构化目录或 API；2026-11-27 实测 200 |
| https://deepseekharness.online | 介绍站（「一切皆插件的开源 Agent Harness」） | 无目录数据；实测 200 |
| https://dshdesktop.com / https://dshdesktop.cn | DSH Desktop 客户端产品站 | 不是插件市场；实测 200 |
| deepseek-aps.com.cn、deepseek-ep.com.cn、deepseek-nw.com、deepseekdl.net、deepseekmc.net、deepseek-nw.com 等 | 疑似仿冒/引流域名（搜索引擎结果混入） | 2026-11-27 浏览器搜索实测出现，**不要访问或引用** |

## 分源细节（字段、参数、验证方式）

### dsh.so（格式 1，推荐首选）
- 端点：
  - `https://cdn.dsh.so/market/index.json` —— format 1 索引；顶层 `format`、`title`、`description`、`metadata`（categories/labels/sortKeys）、`plugins`。
  - `https://cdn.dsh.so/market/top-rank.json` —— 同 format 1，1,200 条精选榜单（`metadata.category="stars"`，带 `rank`）。
  - `https://dsh.so/search-index.json` —— 站内搜索索引 v2（`{v,d:{c,u},i:[[...]]}`，32,994 条），非 format 1，不建议直接接。
- 实测：index 中 8,723 条 `source.type="git"`（含 commit SHA）、7,053 条 `source.type="npm"`；所有条目带 `install-verified` 与 `risk-low` 标签；16 分类、25 标签、2 排序键（stars、active 等）。站点 FAQ 说明验证分级 L1（GitHub 可找到）→ L5（可加载运行）。
- 抓取时间：2026-11-27 12:59:10 +08:00 (Asia/Shanghai)；原始样本见 `raw/sites/dshso-index-sample.json` 等。

### awesome-dsh-plugin（格式 1 + 目录 JSON）
- format-1 索引：`https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`（6,974 条，全部 npm 源；format 1；23 分类；`versions[0].source.type="npm"`）。同一文档镜像：`https://awesome-dsh-plugin.com/index.json`、`https://dshmarket.com/index.json`（6,972 条，与 npm CDN 版本略有条数差）。
- 目录 JSON：`https://awesome-dsh-plugin.com/plugins.json`（`{name,url,source,updated,count,categories,plugins}`，count=13,445，updated=2026-11-26；每条含 npm、stars、downloads、capabilities、description.en/zh）。
- awesome 清单：`https://github.com/awesome-dsh-plugin/awesome-dsh-plugin` 的 README 13,471 行条目，声明「dsh 0.2.1+ 在 Plugins → Discover → Index sources 添加 `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`」。
- 抓取时间：2026-11-27 12:59:10 +08:00 (Asia/Shanghai)。

### DSH 1024Store（私有 API + awesome）
- `GET https://deepseek1024.com/api/v2/plugins?page=N&limit=200` → `{plugins[],page,limit,total,totalPages,catalogTotal,categories[],generatedAt,source}`。
- 实测 `total=catalogTotal=14,226`，`totalPages=72`，`generatedAt=2026-11-27T04:05:48.548Z`，`source="stale"`（KV 快照）。
- 每条字段：`id,name,owner,url(+repository),category,description{en,zh},install`（如 `dsh plugin --profile web add @wxg-prc-cpg/dsh-weknora` 或 `github:owner/repo#path:...`）`, installCount,installerCount,firstInstallCount,reinstallCount,updateCount,removeCount,failureCount,installs24h/7d/30d,npmDownloads7d,stars,forks,pushedAt,updatedAt,growth24h/7d/30d`。
- 分类（11）：tools 4195、ui 2704、dev 1669、skill 1060、session 909、model 839、workflow 803、fun 571、notify 515、theme 507、memory 454。
- 官方 API 文档：`https://github.com/imsai-sh/dsh-1024store/blob/main/web/docs/api.md`（v1：`/api/v1/plugins` 最多 500 条安装视图、`/api/v1/registry` 安装量榜、`/api/v1/plugins/search` 限流 50/日匿名；公开子域 `api.deepseek1024.com/v1/plugins/search`）。
- GitHub 清单：`https://github.com/imsai-sh/awesome-deepseek-harness-plugins` 的 README/`catalog/README.md` 由 API 自动生成，收录 14,226 条（含 PR 收录与 GitHub `dsh-plugin` topic 自动发现）。
- 抓取时间：2026-11-27 12:59:10 +08:00 (Asia/Shanghai)；3 页 600 条全量存于 `raw/1024store-page{1,2,3}.json`。

### dshfind（来源 manifest + API）
- manifest（532B）：`{manifestVersion:"1.0.0", providerId:"com.dshfind.catalog", transport:{kind:"https-json",endpoint:"https://api.dshfind.com/market/v1/plugins",method:"GET"}, query:{supported:["q","category","cursor","limit"],defaultLimit:50,maxLimit:100,sorts:[]}}`。
- 数据：`GET .../market/v1/plugins?limit=100[&cursor=...]` → `{schemaVersion,generatedAt,revision,items[],page:{nextCursor,total}}`；实测 `total=29,193`，`generatedAt=2026-11-26T23:35:43Z`，`revision="sha256:..."`；条数 100/页；`page` 参数被忽略（必须用 cursor）。
- item 字段：`id,name,displayName,summary,repository:{url},package:{registry:"npm",name} | null,publisher:{name,url},categories[],latestVersion,updatedAt`。
- 注意：这份 manifest 是它自定的「来源描述」，与官方 format 1 不是同一格式，接进 Discover 需要写转换或用它的客户端。
- 抓取时间：2026-11-27 12:59:10 +08:00 (Asia/Shanghai)；原始数据 `raw/dshfind-manifest.json`、`raw/dshfind-plugins-p1.json`、`p2.json`。

### dshbase / dsh-plugin.org / dshmarket.dev / plugin-dsh.com
- dshbase：`GET https://dshbase.com/search-index.json` → `{plugins[26846],posts[58],pages[12]}`；plugin 字段 `{name,slug,owner,desc,desc_zh,cat,ucs[],stars,test,cmd,q}`。无版本、无更新时间。
- dsh-plugin.org：HTML 首页显示 `28,570 Plugins indexed / 28,569 Verified / 544K Total stars / 50.1K Total forks`，11 个分类；未发现 JSON 端点（探测 `/api/plugins、/plugins.json、/search-index.json` 等均 404）。
- dshmarket.dev：HTML 首页 `11,979 个插件、8 个分类、数据更新 2026-11-20`；未发现 JSON 端点。
- plugin-dsh.com：`GET /data/search.en.json` → `{p:[[name,repo,desc,category,stars,added,updated,installCmd,owner],...],t:...}`，212 条。
- 抓取时间：2026-11-27 12:59:10 +08:00 (Asia/Shanghai)。

### npm registry（真实性锚点，不是市场）
- 实测查询（250 上限）：
  - `text=keywords:dsh-plugin&size=250` → 250 条，全部带 `dsh-plugin` 关键词；registry `total=17,676`（模糊匹配虚高，不可当规模）。
  - `text=keywords:dsh&size=250` → 250 条，189 条带 `dsh-plugin`；total=20,158。
  - `text=dsh-plugin&size=250` → 250 条，154 条带关键词；total=318,096。
  - `text=deepseek harness&size=250` → 250 条，71 条带关键词；total=51,785。
  - `text=scope:deepseek-ai` 不可用（按关键词搜索会把结果打散）；用 `text=@deepseek-ai/dsh` 可拿到官方包。
- 去重后 764 个包、其中 440 个显式带 `dsh-plugin` 关键词，合计周下载约 283.6 万；头部：`dshmarket` 27.6 万/周、`dsh-mobile-plugin` 23.1 万/周、`dsh-agent-compare` 14.3 万/周、`dsh-remote` 13.1 万/周、`dsh-windows-mcp` 12.1 万/周。
- 局限：npm search 的 `total` 是模糊匹配；下载量会被 CI/市场安装器放大（例如 `dshmarket` 月下载 129.9 万 ≠ 真人）；关键词缺失的插件不会出现。

## 附：官方 format 1 要点（来自 @deepseek-ai/dsh-plugin-market-index 包内 README/类型定义，tarball 实测）

- 顶层：`{ format: 1, title: LocalizedText, description?: LocalizedText, metadata: { categories: {id:{title}}, labels: {id:{title}}, sortKeys: {id:{title,order:"asc"|"desc"}} }, plugins: MarketPlugin[] }`。
- MarketPlugin：`{ name(npm 包名，索引内唯一), title?, description?, icon?(相对 URL 会按索引 URL 解析；内联 data: 上限 32KiB), author?, homepage?, repository?:{url,directory?}, metadata:{ category?, keywords[], labels[], sortKeys{} }, versions: MarketVersion[]（非空，按 SemVer 降序） }`。
- MarketVersion：`{ version(精确 SemVer), publishTimestamp(Unix 秒), source: {type:"npm",registry?} | {type:"git",url,commit(40 位小写 SHA),path?}, engines:{dsh?:SemVer range} }`。
- 安装参数由 `marketInstallTarget(name,version)` 生成：npm → `name@version`；git → `git+<url>.git#<commit>`（包在子目录再加 `&path:/<path>`）。
- 读取器行为（`@deepseek-ai/dsh-plugin-market`）：`indexes` 默认空，超时 15s，体积上限 128MiB，缓存 10min；拒绝重定向；校验失败报 `plugin-market/invalid-index`；仅信任已配置 URL。
- 校验器「不负责」的部分：不核对 name/version/publishTimestamp/engines 与真实包是否一致，也不保证包声明了 `dsh.bundle` —— 所以索引可信度仍取决于生成方。

## 去重与聚合建议（详见 notes-for-readme.md）

- 主键：**GitHub 仓库 `owner/repo` + 包内目录**（monorepo 插件必须带 path）；npm 包名作为第二主键；不要用展示名（重名高发：多个条目都叫 `dsh-plugin` / `deepseek-harness`）。
- 可信度分级：官方 npm 包 > 同时出现在 ≥2 个独立索引 > 单源且只有 git 源 > 只有目录站 HTML。
- 剔除规则：同名不同仓的仿冒、宣称「免 Key 免费前沿模型」的推广型插件（如 `dsh-tokenbank`、`@ebony-vinyl/dsh-our-free-model`）、无仓库只有 zip 的条目。

## 风险提示（给下游消费者）

1. **星标/下载数普遍不可信**：dshbase 里 `rea` 显示 418,694 stars、dsh.so 里 `dsh-our-free-model` 83,594 stars，明显是聚合来源错配或刷量；排序前必须交叉验证。
2. **推广型插件混入**：「免费 API Key/免费顶级模型」类插件（`dsh-tokenbank`、`@ebony-vinyl/dsh-our-free-model` 等）下载量靠前，存在账号/凭据风险。
3. **安装即执行代码**：插件市场本质是下载并运行 npm/git 代码，format-1 索引只校验格式不校验内容；DSH 的审批与沙箱（`dsh-sandbox`/`dsh-permission-presets`）仍是最后防线。
4. **数据时效**：1024Store 明确返回 `source:"stale"`；dshmarket.dev 自称更新到 2026-11-20；各源 `generatedAt` 不同，聚合时要记录抓取时间而不是相信站点的「总收录数」。
5. **仿冒域名**：搜索引擎结果里混入 deepseek-aps.com.cn、deepseek-ep.com.cn、deepseekdl.net、deepseekmc.net 等，均非官方，请勿请求。
6. **format-1 索引体积**：dsh.so 索引约 11MB、awesome 索引约 4.8MB；插件市场读取上限 128MiB 但 15s 超时，建议自建镜像/CDN 并做裁剪（按分类或语言）。
