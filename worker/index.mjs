/**
 * Cloudflare Worker 入口（可部署版）。
 *
 * 实际路由逻辑与 server/preview.mjs 共用 lib/runtime.mjs 的 createWorkerHandler；
 * 目录数据在部署时由 dist/catalog.mjs 打包进 Worker。
 *
 * 如果要在 Cloudflare Dashboard 的 Quick Edit 里直接粘贴单文件版本，
 * 请使用构建产物 dist/worker.bundle.mjs（由 scripts/build-worker.mjs 生成，零 import）。
 *
 * 部署：
 *   npm run build
 *   npx wrangler deploy
 * 部署后 manifest URL：https://<worker>.<subdomain>.workers.dev/catalog-source.json
 */

import catalog from "../dist/catalog.mjs";
import { createWorkerHandler } from "../lib/runtime.mjs";

export default createWorkerHandler(catalog);
