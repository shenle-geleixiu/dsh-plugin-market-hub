# 构建报告（BUILD-REPORT.md）

本文件由 node scripts/build.mjs 自动生成，请勿手改。

## 概览

| 项目 | 值 |
| --- | --- |
| 构建时间 | 2026-12-04T04:05:50.788Z |
| providerId | io.github.shenle-geleixiu.dsh-market-hub |
| 目录 revision | sha256:d456ed996bf23b8af9499efed301829c145407570c1c125152fc549dc68ddcfe |
| manifest endpoint origin | https://dsh-market-hub.netlify.app |
| 最终条目数 | **480**（目标 480，允许区间 200–600） |
| 精选固定条目 | 80 |
| 目录分类数 | 9 |
| 构建耗时 | 45.3 s |
| Node 版本 | v27.0.0-alpha.0.2.0 |
| 抓取模式 | 在线抓取 |

### 产物体积

| 文件 | 大小 |
| --- | --- |
| dist/catalog.json | 680.4 KiB |
| dist/catalog.mjs | 512.2 KiB |
| dist/catalog-source.json | 887 B |
| dist/catalog-source.static.json | 799 B |
| dist/v1/plugins | 65.9 KiB |
| dist/_headers | 416 B |
| dist/worker.bundle.mjs | 528.7 KiB |
| 合计 | 1.75 MiB |

### Cloudflare Dashboard 单文件 Worker

- 单文件版本：dist/worker.bundle.mjs（528.7 KiB，上限 3 MiB）；
- 用法：把该文件全文粘贴到 Cloudflare Dashboard -> Workers & Pages -> 选择或新建 Worker -> Edit code（Quick Edit）-> Deploy；
- 文件内已内联目录数据与全部运行时，零 import / require，入口为 export default createWorkerHandler(catalog)；
- 部署完成后 manifest URL 为 https://<worker>.<subdomain>.workers.dev/catalog-source.json，endpoint 由 new URL(request.url).origin 动态生成。

## 数据来源

| 来源 | 名称 | 状态 | 请求数 | 原始条目 | 归一化条目 | 跳过 | 最终命中 | 独占 | 耗时 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| curated | 人工精选清单 | ok | 91 | 0 | 92 | 0 | 80 | 80 | 28.9 s |
| 1024store | DSH 1024Store | ok | 4 | 800 | 800 | 0 | 230 | 194 | 3.5 s |
| dshfind | dshfind | ok | 6 | 600 | 600 | 0 | 69 | 55 | 3.8 s |
| npm-search | npm registry 搜索 | ok | 4 | 1000 | 999 | 1 | 211 | 90 | 3.0 s |
| dsh-so | dsh.so 市场索引 | ok | 1 | 16542 | 16542 | 0 | 237 | 28 | 2.7 s |
| dsh-plugin-catalog | dsh-plugin-catalog 索引 | ok | 1 | 7585 | 7585 | 0 | 118 | 33 | 1.4 s |

「最终命中」表示最终目录里至少带该来源标记的条目数（多来源条目会重复计数），「独占」按精选 > 1024Store > dshfind > npm-search 的优先级取主来源。

## 去重与筛选

| 指标 | 值 |
| --- | --- |
| 归一化候选总数 | 3077 |
| 去重后合并条目 | 2095 |
| 去重丢弃（重复条目） | 982 |
| 归一化跳过（缺身份/文本非法等） | 1 |
| 上游候选裁剪（官方核心库过滤 + format-1 索引取子集） | 23541 |

归一化跳过原因：

- 与 DSH 无关（query 要求提及 dsh/deepseek/harness）：1

## 分类分布

| 分类 ID | 名称 | 条目数 |
| --- | --- | --- |
| ui | 界面与交互 | 113 |
| skill | 技能包 | 48 |
| memory | 记忆与上下文 | 87 |
| mcp | MCP 连接 | 16 |
| devtools | 开发与运行时 | 164 |
| integration | 外部集成 | 103 |
| theme | 主题与外观 | 35 |
| productivity | 效率与工作流 | 134 |
| other | 其他 | 29 |

## 抓取细节与错误

- curated：文件：data/curated.json 35 条，research/curated-plugins.json 57 条。npm latest 刷新：91 成功 / 0 失败。
- 1024store：分页：第1页 200 条，第2页 200 条，第3页 200 条，第4页 200 条（上游声明共 14272 条）。
- dshfind：查询：MCP=100/1096，记忆=100/968，技能=100/1441，主题=100/608，工作流=100/316，插件=100/8719。
- npm-search：查询：keywords:dsh-plugin=250/18741，keywords:deepseek-harness=250/20840，keywords:dsh=250/21246，官方 @deepseek-ai 系列=250/219205。
- dsh-so：分页：第1页 16542 条（上游声明共 16542 条）。
- dsh-plugin-catalog：分页：第1页 7585 条（上游声明共 7585 条）。

## 静态快照与已知限制

- dist/v1/plugins 是静态降级快照，只含 defaultLimit（50）条首页条目；静态文件无法实现 cursor 分页、q 搜索与 category 过滤。
- 对应地，静态托管请使用 dist/catalog-source.static.json（query.supported 为空）；动态服务（Worker / preview）使用 dist/catalog-source.json（支持 q / category / cursor / limit）。
- GitHub Pages 和 raw.githubusercontent 对无扩展名文件返回 text/plain 或 application/octet-stream，而 Host 只接受 application/json 或 application/*+json，因此不能直接把 GitHub Pages 当作标准来源 endpoint；本仓库的 Cloudflare Pages _headers 配置可以修正 MIME，但静态快照仍受分页能力限制。

## 复现命令

    node scripts/build.mjs --origin https://dsh-market-hub.netlify.app
    node scripts/validate.mjs
    node server/preview.mjs
