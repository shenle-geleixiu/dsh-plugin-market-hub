#!/usr/bin/env node
/**
 * 零依赖本地预览服务器（Node 原生 http）。
 *
 * 路由：
 *   GET /catalog-source.json         标准来源 manifest（按请求 Host + x-forwarded-proto 生成同源 endpoint）
 *   GET /catalog-source.static.json  静态托管降级 manifest
 *   GET /v1/plugins                  标准 provider page（q / category / cursor / limit）
 *   GET /catalog.json                完整内部目录（含来源统计，便于调试）
 *   GET /health                      健康检查
 *   GET /                            简单 HTML 说明页
 *
 * 环境变量：
 *   PORT            监听端口，默认 8787
 *   CATALOG_ORIGIN  强制 manifest 使用的 origin（例如 https://xxx.trycloudflare.com），
 *                   未设置时按 Host 头 + x-forwarded-proto 推导
 *   CATALOG_PATH    catalog.json 路径，默认 dist/catalog.json
 *
 * 快速隧道演示：
 *   node server/preview.mjs
 *   cloudflared tunnel --url http://127.0.0.1:8787
 * 然后把输出的 https://xxx.trycloudflare.com/catalog-source.json 作为 manifest URL 添加。
 */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  JSON_HEADERS,
  buildManifest,
  buildStaticManifest,
  handlePlugins,
  renderIndexHtml,
} from "../lib/runtime.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
const CATALOG_ORIGIN = process.env.CATALOG_ORIGIN;
const CATALOG_PATH = process.env.CATALOG_PATH ?? path.join(ROOT, "dist", "catalog.json");
const startedAt = Date.now();

let catalog;
let catalogText;
try {
  catalogText = await readFile(CATALOG_PATH, "utf8");
  catalog = JSON.parse(catalogText);
} catch (error) {
  console.error("[preview] 无法读取 " + CATALOG_PATH + "：" + String(error?.message ?? error));
  console.error("[preview] 请先运行 npm run build 生成 dist/catalog.json");
  process.exit(1);
}

function requestOrigin(request) {
  if (typeof CATALOG_ORIGIN === "string" && CATALOG_ORIGIN.length > 0) {
    return CATALOG_ORIGIN.replace(/\/+$/u, "");
  }
  const forwardedProto = String(request.headers["x-forwarded-proto"] ?? "")
    .split(",")[0]
    .trim();
  const proto = forwardedProto.length > 0 ? forwardedProto : request.socket.encrypted === true ? "https" : "http";
  const forwardedHost = String(request.headers["x-forwarded-host"] ?? "").split(",")[0].trim();
  const host = forwardedHost.length > 0 ? forwardedHost : request.headers.host ?? "127.0.0.1:" + String(PORT);
  return proto + "://" + host;
}

function sendJson(response, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    ...JSON_HEADERS,
    "content-length": String(Buffer.byteLength(body, "utf8")),
    ...extraHeaders,
  });
  response.end(body);
}

function sendText(response, status, contentType, text) {
  response.writeHead(status, {
    "content-type": contentType,
    "content-length": String(Buffer.byteLength(text, "utf8")),
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*",
  });
  response.end(text);
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://" + String(request.headers.host ?? "127.0.0.1:" + String(PORT)));
  const method = request.method ?? "GET";
  const origin = requestOrigin(request);
  console.log("[preview] " + method + " " + url.pathname + (url.search.length > 0 ? url.search : ""));

  if (method === "OPTIONS") {
    response.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, HEAD, OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    response.end();
    return;
  }
  if (method !== "GET" && method !== "HEAD") {
    sendJson(response, 405, { error: "method not allowed", code: "method-not-allowed" });
    return;
  }
  const isHead = method === "HEAD";

  switch (url.pathname) {
    case "/":
      sendText(response, 200, "text/html; charset=utf-8", renderIndexHtml(catalog, origin));
      return;
    case "/health":
      sendJson(response, 200, {
        ok: true,
        items: catalog.items.length,
        generatedAt: catalog.generatedAt,
        revision: catalog.revision,
        providerId: catalog.providerId,
        origin,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      });
      return;
    case "/catalog-source.json":
      sendJson(response, 200, buildManifest(catalog, origin));
      return;
    case "/catalog-source.static.json":
      sendJson(response, 200, buildStaticManifest(catalog, origin));
      return;
    case "/catalog.json":
      sendText(response, 200, "application/json; charset=utf-8", catalogText);
      return;
    case "/v1/plugins": {
      const result = handlePlugins(catalog, url.searchParams);
      if (isHead) {
        response.writeHead(result.status, { ...JSON_HEADERS });
        response.end();
        return;
      }
      sendJson(response, result.status, result.body);
      return;
    }
    default:
      sendJson(response, 404, { error: "not found", code: "not-found", path: url.pathname });
  }
});

server.listen(PORT, HOST, () => {
  const displayOrigin = CATALOG_ORIGIN ?? "http://127.0.0.1:" + String(PORT);
  console.log("[preview] DSH Market Hub 标准来源预览服务已启动");
  console.log("[preview] 健康检查   " + displayOrigin + "/health");
  console.log("[preview] manifest    " + displayOrigin + "/catalog-source.json");
  console.log("[preview] endpoint    " + displayOrigin + "/v1/plugins");
  console.log("[preview] 目录条目    " + String(catalog.items.length) + " 条，revision " + String(catalog.revision));
  if (CATALOG_ORIGIN === undefined) {
    console.log("[preview] 提示：本地 http manifest 不能直接被生产 Host 接受；用 cloudflared quick tunnel 获得 https 后，");
    console.log("[preview]       把 https://xxx.trycloudflare.com/catalog-source.json 粘贴到市场「添加标准来源」。");
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    console.log("[preview] 收到 " + signal + "，关闭服务器");
    server.close(() => process.exit(0));
  });
}