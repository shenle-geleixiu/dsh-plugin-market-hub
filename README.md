# DSH Market Hub

一个符合 **DSH Community Market 标准来源契约**（manifest 1.0.0 / provider page 1.0.0）的聚合插件目录来源：
把 DSH 1024Store、dshfind、npm registry 搜索与人工精选清单归一化为一份可被 DSH Desktop 直接登记的
标准 HTTPS 目录来源（当前 480 条高质量条目）。

- 主文档（中文）：[README.zh.md](README.zh.md)
- 添加到 DSH 的逐步教程与排错表：[docs/ADDING-SOURCE.zh.md](docs/ADDING-SOURCE.zh.md)
- 构建统计：[BUILD-REPORT.md](BUILD-REPORT.md)

## 30 秒上手

```bash
npm install
node scripts/build.mjs --origin https://example.workers.dev
node scripts/validate.mjs
npm test
node server/preview.mjs        # manifest: http://127.0.0.1:8787/catalog-source.json
```

需要系统代理时（Node >= 24）：

```powershell
$env:NODE_USE_ENV_PROXY = "1"; node scripts/build.mjs
```

长期可用来源请部署 Cloudflare Worker：

```bash
npx wrangler login
npx wrangler deploy
# manifest URL: https://dsh-market-hub.<subdomain>.workers.dev/catalog-source.json
```

如果不想本地跑 wrangler：构建产物 `dist/worker.bundle.mjs` 是零 import 的单文件 Worker（约 532 KiB），
可整段粘贴到 Cloudflare Dashboard → Workers & Pages → Quick Edit → Deploy。

> GitHub Pages / raw.githubusercontent 对无扩展名文件返回 text/plain 或 application/octet-stream，
> 不能作为本契约的 endpoint，因此必须使用 Worker / preview 这类能动态返回 application/json 并支持
> cursor 分页的服务。详见主文档的「已知限制」一节。