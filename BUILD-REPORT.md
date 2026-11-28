# 构建报告（BUILD-REPORT.md）

本文件由 node scripts/build.mjs 自动生成，请勿手改。

## 概览

| 项目 | 值 |
| --- | --- |
| 构建时间 | 2026-11-28T04:06:30.552Z |
| providerId | io.github.shenle-geleixiu.dsh-market-hub |
| 目录 revision | sha256:7a8490a2b909a1d0e5eba19b43678d085c24350093b681c4606613eaf0b50187 |
| manifest endpoint origin | https://dsh-market-hub.netlify.app |
| 最终条目数 | **480**（目标 480，允许区间 200–600） |
| 精选固定条目 | 80 |
| 目录分类数 | 9 |
| 构建耗时 | 84.2 s |
| Node 版本 | v27.0.0-alpha.0.2.0 |
| 抓取模式 | 在线抓取 |

### 产物体积

| 文件 | 大小 |
| --- | --- |
| dist/catalog.json | 685.6 KiB |
| dist/catalog.mjs | 515.3 KiB |
| dist/catalog-source.json | 887 B |
| dist/catalog-source.static.json | 799 B |
| dist/v1/plugins | 68.3 KiB |
| dist/_headers | 416 B |
| dist/worker.bundle.mjs | 531.8 KiB |
| 合计 | 1.76 MiB |

### Cloudflare Dashboard 单文件 Worker

- 单文件版本：dist/worker.bundle.mjs（531.8 KiB，上限 3 MiB）；
- 用法：把该文件全文粘贴到 Cloudflare Dashboard -> Workers & Pages -> 选择或新建 Worker -> Edit code（Quick Edit）-> Deploy；
- 文件内已内联目录数据与全部运行时，零 import / require，入口为 export default createWorkerHandler(catalog)；
- 部署完成后 manifest URL 为 https://<worker>.<subdomain>.workers.dev/catalog-source.json，endpoint 由 new URL(request.url).origin 动态生成。

## 数据来源

| 来源 | 名称 | 状态 | 请求数 | 原始条目 | 归一化条目 | 跳过 | 最终命中 | 独占 | 耗时 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| curated | 人工精选清单 | ok | 91 | 0 | 92 | 0 | 80 | 80 | 35.9 s |
| 1024store | DSH 1024Store | ok | 4 | 800 | 800 | 0 | 242 | 206 | 9.7 s |
| dshfind | dshfind | ok | 6 | 600 | 600 | 0 | 67 | 53 | 9.2 s |
| npm-search | npm registry 搜索 | ok | 4 | 1000 | 1000 | 0 | 222 | 96 | 9.9 s |
| dsh-so | dsh.so 市场索引 | ok | 1 | 15776 | 15776 | 0 | 237 | 19 | 12.5 s |
| dsh-plugin-catalog | dsh-plugin-catalog 索引 | ok | 1 | 7076 | 7076 | 0 | 121 | 26 | 6.7 s |

「最终命中」表示最终目录里至少带该来源标记的条目数（多来源条目会重复计数），「独占」按精选 > 1024Store > dshfind > npm-search 的优先级取主来源。

## 去重与筛选

| 指标 | 值 |
| --- | --- |
| 归一化候选总数 | 3078 |
| 去重后合并条目 | 2066 |
| 去重丢弃（重复条目） | 1012 |
| 归一化跳过（缺身份/文本非法等） | 0 |
| 上游候选裁剪（官方核心库过滤 + format-1 索引取子集） | 22266 |

## 分类分布

| 分类 ID | 名称 | 条目数 |
| --- | --- | --- |
| ui | 界面与交互 | 121 |
| skill | 技能包 | 53 |
| memory | 记忆与上下文 | 87 |
| mcp | MCP 连接 | 14 |
| devtools | 开发与运行时 | 163 |
| integration | 外部集成 | 112 |
| theme | 主题与外观 | 34 |
| productivity | 效率与工作流 | 127 |
| other | 其他 | 24 |

## 抓取细节与错误

- curated：文件：data/curated.json 35 条，research/curated-plugins.json 57 条。npm latest 刷新：91 成功 / 0 失败。
- 1024store：分页：第1页 200 条，第2页 200 条，第3页 200 条，第4页 200 条（上游声明共 14234 条）。
- dshfind：查询：MCP=100/1029，记忆=100/913，技能=100/1363，主题=100/575，工作流=100/294，插件=100/8236。
- npm-search：查询：keywords:dsh-plugin=250/17848，keywords:deepseek-harness=250/19964，keywords:dsh=250/20316，官方 @deepseek-ai 系列=250/214527。
- dsh-so：分页：第1页 15776 条（上游声明共 15776 条）。
- dsh-plugin-catalog：分页：第1页 7076 条（上游声明共 7076 条）。

## 静态快照与已知限制

- dist/v1/plugins 是静态降级快照，只含 defaultLimit（50）条首页条目；静态文件无法实现 cursor 分页、q 搜索与 category 过滤。
- 对应地，静态托管请使用 dist/catalog-source.static.json（query.supported 为空）；动态服务（Worker / preview）使用 dist/catalog-source.json（支持 q / category / cursor / limit）。
- GitHub Pages 和 raw.githubusercontent 对无扩展名文件返回 text/plain 或 application/octet-stream，而 Host 只接受 application/json 或 application/*+json，因此不能直接把 GitHub Pages 当作标准来源 endpoint；本仓库的 Cloudflare Pages _headers 配置可以修正 MIME，但静态快照仍受分页能力限制。

## 复现命令

    node scripts/build.mjs --origin https://dsh-market-hub.netlify.app
    node scripts/validate.mjs
    node server/preview.mjs
