# 把 DSH Market Hub 添加为社区插件市场来源

本文是一份可照着操作的教程：从拿到 manifest URL，到在 DSH Desktop 里完成来源登记、验证目录可用，
最后给出常见故障的排错表。命令示例以 PowerShell（`pwsh`）为主，bash 用法一致。

目录：

- [前置条件](#前置条件)
- [第一步：拿到 https manifest URL](#第一步拿到-https-manifest-url)
- [第二步：手动验证 manifest 与 endpoint](#第二步手动验证-manifest-与-endpoint)
- [第三步：在 DSH 里添加来源](#第三步在-dsh-里添加来源)
- [第四步：验证目录可用](#第四步验证目录可用)
- [第五步：安装插件前的注意事项](#第五步安装插件前的注意事项)
- [本地端到端演示（cloudflared quick tunnel）](#本地端到端演示cloudflared-quick-tunnel)
- [排错表](#排错表)
- [自检清单](#自检清单)

---

## 前置条件

1. 一份由本仓库生成的、可通过 **https** 访问的 manifest，例如：
   - Cloudflare Worker：`https://dsh-market-hub.<subdomain>.workers.dev/catalog-source.json`
   - cloudflared quick tunnel：`https://<随机子域>.trycloudflare.com/catalog-source.json`
2. DSH Desktop 版本包含 **社区插件市场**（来源 → 添加标准来源）。
3. 目标主机返回 **`application/json; charset=utf-8`**，且 endpoint 与 manifest **同源**、
   路径以 `/v1/plugins` 结尾、标准 443、无 query/fragment。
4. 本机可以访问该 https 域名（公司网络 / 代理环境请确认放通 443）。

## 第一步：拿到 https manifest URL

### 方案 A：Cloudflare Worker（长期推荐）

#### A2：Cloudflare Dashboard 单文件粘贴（不本地跑 wrangler）

仓库构建会生成单文件 Worker：`dist/worker.bundle.mjs`（约 532 KiB，零 import，入口 export default { fetch }）。

1. 打开 Cloudflare Dashboard → Workers & Pages → 选择或新建 Worker；
2. Edit code（Quick Edit）→ 把 `dist/worker.bundle.mjs` 全文粘贴进去；
3. Deploy；
4. manifest URL 就是 `https://<worker>.<subdomain>.workers.dev/catalog-source.json`。

更新目录时重新 `npm run build` 再粘贴部署即可。

```powershell
cd dsh-market-hub
npm install
$env:NODE_USE_ENV_PROXY = "1"      # 只有在需要系统代理时才设置
node scripts/build.mjs
node scripts/validate.mjs
npx wrangler login
npx wrangler deploy
```

部署输出会给出 `https://dsh-market-hub.<subdomain>.workers.dev`，于是 manifest URL 是：

```text
https://dsh-market-hub.<subdomain>.workers.dev/catalog-source.json
```

### 方案 B：本地 preview + cloudflared quick tunnel（适合演示）

```powershell
# 终端 1
cd dsh-market-hub
node server/preview.mjs            # 默认 http://127.0.0.1:8787

# 终端 2（先确认已安装 cloudflared）
cloudflared tunnel --url http://127.0.0.1:8787
```

cloudflared 会打印形如 `https://random-words.trycloudflare.com` 的地址，manifest URL 是：

```text
https://random-words.trycloudflare.com/catalog-source.json
```

preview 会读取 `x-forwarded-proto` 与 `Host` 自动生成同源 endpoint，无需额外配置。
隧道重启后域名会变，**换域名后要重新添加来源**。

### 方案 C：静态主机的降级快照

把仓库 `dist/` 发布到 Cloudflare Pages / Netlify 后，添加的是：

```text
https://<你的静态站点>/catalog-source.static.json
```

这种方式只提供首 50 条、不支持搜索 / 分类 / 分页（静态 `v1/plugins` 是固定快照）。
不要使用 GitHub Pages / `raw.githubusercontent.com` 的裸文件地址（MIME 不可控，见排错表）。

## 第二步：手动验证 manifest 与 endpoint

PowerShell 检查 manifest：

```powershell
$manifestUrl = "https://dsh-market-hub.<subdomain>.workers.dev/catalog-source.json"
$manifest = Invoke-WebRequest -Uri $manifestUrl -UseBasicParsing
$manifest.StatusCode                       # 期望 200
$manifest.Headers["Content-Type"]          # 期望 application/json; charset=utf-8
$json = $manifest.Content | ConvertFrom-Json
$json.manifestVersion                      # 期望 1.0.0
$json.transport.endpoint                   # 期望与 manifest 同源的 https://.../v1/plugins
$json.query.supported                      # 期望包含 q/category/cursor/limit
```

检查 endpoint（Host 发现页也是用 limit=100 + cursor 扫描的）：

```powershell
$endpoint = $json.transport.endpoint
$page = Invoke-WebRequest -Uri ($endpoint + "?limit=5") -UseBasicParsing
$page.Headers["Content-Type"]              # 期望 application/json; charset=utf-8
$body = $page.Content | ConvertFrom-Json
$body.schemaVersion                        # 期望 1.0.0
$body.items.Count                          # 期望 <= 5
$body.page.total                           # 目录总条数
$body.page.nextCursor                      # 有下一页时存在，且是不透明 base64url

# 跟随 cursor 取下一页
$next = Invoke-WebRequest -Uri ($endpoint + "?limit=5&cursor=" + [uri]::EscapeDataString($body.page.nextCursor)) -UseBasicParsing
($next.Content | ConvertFrom-Json).items.Count
```

检查搜索与分类（重复 category 是 OR 语义）：

```powershell
$q = Invoke-WebRequest -Uri ($endpoint + "?q=memory&limit=3") -UseBasicParsing
($q.Content | ConvertFrom-Json).page.total

$c = Invoke-WebRequest -Uri ($endpoint + "?category=ui&category=theme&limit=3") -UseBasicParsing
($c.Content | ConvertFrom-Json).items | Select-Object displayName, categories
```

健康检查（如果部署的是本仓库的 Worker / preview）：

```powershell
Invoke-WebRequest -Uri "https://dsh-market-hub.<subdomain>.workers.dev/health" -UseBasicParsing | Select-Object -ExpandProperty Content
```

期望返回一份 JSON，包含 ok=true、items（当前 480）、revision（sha256:...）、providerId=io.github.shenle-geleixiu.dsh-market-hub。

## 第三步：在 DSH 里添加来源

1. 打开 DSH Desktop → **社区插件市场**。
2. 进入 **来源**（Sources）页面。
3. 点击 **添加标准来源**。
4. 粘贴第一步得到的 **manifest URL**（必须是 https，指向 manifest，不是 endpoint）。
5. 保存。此时市场会校验 manifest 的 schema、providerId、origin 关系与 endpoint 形态。
6. 在来源列表里 **选中** 刚添加的来源（市场不会预选任何来源，也不会自动回退到其他来源）。
7. 首次选中后 Host 会按 cursor 扫描完整来源（本目录 480 条、约 5 页），扫描完成后即可浏览。

> 添加来源不等于安装任何插件；它只让市场读取这份只读目录。

## 第四步：验证目录可用

- 目录里应出现约 **480** 条条目，卡片会显示名称、摘要与分类；
- 在搜索框输入 `memory` / `mcp` / `sidebar` 等关键词应有结果（Host 在本地索引上做搜索）；
- 选择分类 UI / 主题 等应能过滤（同一来源内本地 OR 过滤）；
- 翻页 / 加载更多应能继续出现新卡片；
- 来源管理页会显示该来源的名称、endpoint host、adapter 类型与最近一次结果时间。

如果目录为空或加载失败，请先看排错表第 4–8 条，再用第二步的命令确认服务端本身是健康的。

## 第五步：安装插件前的注意事项

- 本目录只提供元数据；**收录不代表安全审核或官方背书**；
- 卡片可安装的前提是条目声明了 npm package，且 Host 的 npm latest 复核通过
  （identity 一致、版本精确稳定、DSH bundle 声明合法、当前 profile 可安装）；
- 只有仓库、没有 npm package 的条目仍然可以浏览，但市场不会直接安装；
- 最终安装前会展示精确来源、包名、版本与 profile，需要你明确确认；
- 官方 `@deepseek-ai/dsh-*` 条目也会出现在目录里，但官方包是否适合以社区插件方式安装，
  以 Host 的 bundle 证据与你的实际需求为准。

## 本地端到端演示（cloudflared quick tunnel）

```powershell
# 终端 1：构建并启动预览
cd dsh-market-hub
npm install
node scripts/build.mjs
node server/preview.mjs

# 终端 2：起隧道
cloudflared tunnel --url http://127.0.0.1:8787
# 假设输出地址为 https://tidy-otter-abc.trycloudflare.com

# 终端 3：验证
$m = Invoke-WebRequest -Uri "https://tidy-otter-abc.trycloudflare.com/catalog-source.json" -UseBasicParsing
($m.Content | ConvertFrom-Json).transport.endpoint
```

把 `https://tidy-otter-abc.trycloudflare.com/catalog-source.json` 粘贴到市场即可。
演示结束后可以关闭两个终端；重启隧道后域名会变化，需要重新添加来源。

## 排错表

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 添加来源时报 content-type 不合法 | 用了 GitHub Pages / raw.githubusercontent 的裸文件；静态主机返回 text/plain 或 application/octet-stream | 改用 Worker（推荐）或 preview + 隧道；静态主机需能配置 JSON 响应头（参见 dist/_headers） |
| 添加来源时报 endpoint origin 不一致 | manifest 里的 endpoint 与 manifest URL 不同源（例如 CATALOG_ORIGIN 配错、反向代理改写了 Host、隧道域名变了） | 保证访问域名与生成 manifest 的 origin 一致；必要时设 CATALOG_ORIGIN；重启隧道后重新添加来源 |
| 添加来源时报 schema 错误 / unknown field | manifest 被手工改过，或 Host 契约 major 版本已升级 | 重新构建生成 dist/catalog-source.json，不要手改 manifest；同步 contract/schemas |
| 来源可选，但目录一直为空 | 服务端返回 0 条；或上游全部抓取失败后目录异常 | 访问 /health 与 /v1/plugins?limit=5 确认；查看 BUILD-REPORT.md 的来源状态 |
| 目录只有 50 条 | 添加的是静态降级来源 catalog-source.static.json | 换动态服务（Worker / preview），并添加 catalog-source.json |
| 扫描时提示 response 超过有效 limit | 服务端返回的条目数大于请求的 limit（例如手工改过返回逻辑） | 用本仓库的 lib/runtime.mjs 处理，不要手写返回；validate.mjs 会抓出这类问题 |
| 扫描时提示 total 与条目数不一致 | page.total 被写成固定值 / 分页写入错误的状态 | page.total 必须是当前过滤条件下的完整匹配数；重新构建并 validate |
| 扫描时提示 cursor 重复或无限加载 | cursor 不透明性与 offset 计算错误；或一次构建期间数据被替换 | cursor 用 base64url(JSON)，指纹覆盖过滤条件；发布新目录后重新选择来源触发刷新 |
| 加载更多时报 400 cursor-query-mismatch | 换了搜索词 / 分类后继续用旧 cursor；或 cursor 被截断 | 正常行为：过滤条件变化后从第一页重新开始；客户端应丢弃旧 cursor |
| 本地 http://127.0.0.1 的 manifest 加不进去 | 契约要求 endpoint 是标准 443 的 https，Host 会拒绝 http / 自定义端口 | 本地演示用 cloudflared quick tunnel 获得 https；或部署到 Worker |
| 访问域名超时 / DNS 失败 | 网络 / 代理 / 防火墙阻挡，或 Worker 子域拼错 | 在浏览器直接打开 manifest URL 验证；确认代理放通 443；确认 workers.dev 子域正确 |
| Worker 上目录没更新 | 只更新了 dist 没有重新 deploy（Worker 内嵌目录在部署时打包） | 重新执行 npx wrangler deploy；或看 deploy-worker.yml 是否成功 |
| 精选条目版本号偏旧 | 构建时访问 npm registry 失败，保留了精选清单里的静态值 | 看 BUILD-REPORT.md 的「npm latest 刷新」成功/失败数；网络正常后重新构建 |
| 某些来源条目变少 | 上游 1024Store / dshfind / npm 暂时不可用 | 看 BUILD-REPORT.md 的来源状态（ok / partial / failed），稍后重试构建 |
| 市场提示来源 adapter 不可用 | 注册记录是标准来源，但 manifest 的 transport.kind 被改成了别的值 | transport.kind 必须固定为 https-json，method 固定为 GET |

## 自检清单

- [ ] manifest URL 是 https，响应 Content-Type: application/json; charset=utf-8；
- [ ] manifestVersion=1.0.0，transport.kind=https-json，method=GET；
- [ ] transport.endpoint 与 manifest 同源、标准 443、无 query/fragment、以 /v1/plugins 结尾；
- [ ] defaultLimit <= maxLimit <= 200；
- [ ] 请求 /v1/plugins?limit=100 跟着 page.nextCursor 能扫描到 page.total 条且不重复、不遗漏；
- [ ] 搜索 q=、重复 category= 有结果且语义正确；
- [ ] 服务端失败时市场显示的是该来源的错误与重试，不会自动切到其他来源（契约要求）。