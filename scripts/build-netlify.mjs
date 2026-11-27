#!/usr/bin/env node
/**
 * 生成 Netlify 静态托管产物（持久化标准来源 zip）。
 *
 * 用法：node scripts/build-netlify.mjs --origin https://dsh-market-hub.netlify.app [--items 200] [--out deploy/netlify]
 *
 * 产物（zip 根目录）：
 *   catalog-source.json   标准来源 manifest（query.supported = []，defaultLimit = items）
 *   v1/plugins            标准 provider page（单页快照，≤ items 条）
 *   _headers              Netlify 自定义响应头：为无扩展名的 /v1/plugins 设置 application/json
 *   index.html            说明页
 */
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handlePlugins } from "../lib/runtime.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const index = process.argv.indexOf("--" + name);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback;
}

const origin = arg("origin", "https://dsh-market-hub.netlify.app").replace(/\/+$/u, "");
const itemsLimit = Number(arg("items", "200"));
const outDir = path.resolve(ROOT, arg("out", "deploy/netlify"));
const catalogPath = path.resolve(ROOT, arg("catalog", "dist/catalog.json"));

if (!/^https:\/\/[^/]+$/u.test(origin)) throw new Error("--origin must be a bare https origin");
if (!Number.isInteger(itemsLimit) || itemsLimit < 1 || itemsLimit > 200) throw new Error("--items must be 1..200");

const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
const page = handlePlugins(catalog, new URLSearchParams({ limit: String(itemsLimit) }));
if (page.status !== 200) throw new Error("handlePlugins failed: " + JSON.stringify(page.body));

const body = {
  schemaVersion: "1.0.0",
  generatedAt: catalog.generatedAt,
  revision: catalog.revision,
  items: page.body.items,
  page: { total: page.body.items.length },
};

const providerId = catalog.providerId ?? "io.github.shenle-geleixiu.dsh-market-hub";
const manifest = {
  manifestVersion: "1.0.0",
  providerId,
  name: "DSH Plugin Market Hub",
  description:
    "聚合 DSH 1024Store / dshfind / npm / 精选清单 / format-1 索引的 DSH 插件市场（静态快照），收录不代表安全审核。",
  homepage: origin + "/",
  attribution: {
    name: "dsh-market-hub",
    url: "https://github.com/shenle-geleixiu/dsh-plugin-market-hub",
    notice: "静态快照：" + String(body.items.length) + " 条精选条目。完整动态目录请使用同仓库的 Cloudflare Worker 或 server/preview.mjs。",
  },
  transport: { kind: "https-json", endpoint: origin + "/v1/plugins", method: "GET" },
  query: { supported: [], defaultLimit: itemsLimit, maxLimit: itemsLimit, sorts: [] },
};

const headers = [
  "/v1/plugins",
  "  Content-Type: application/json; charset=utf-8",
  "  Cache-Control: public, max-age=300, stale-while-revalidate=600",
  "  X-Content-Type-Options: nosniff",
  "",
  "/catalog-source.json",
  "  Content-Type: application/json; charset=utf-8",
  "  Cache-Control: public, max-age=300",
  "",
  "/*",
  "  X-Content-Type-Options: nosniff",
  "",
].join("\n");

const indexHtml = [
  "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\">",
  "<title>DSH Plugin Market Hub</title>",
  "<style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:48px auto;padding:0 20px;color:#222}code{background:#f3f3f3;padding:2px 6px;border-radius:4px}</style>",
  "<h1>DSH Plugin Market Hub</h1>",
  "<p>DeepSeek Harness 社区插件市场「标准来源」的聚合静态端点。</p>",
  "<ul>",
  "<li>来源清单（manifest）：<a href=\"/catalog-source.json\">/catalog-source.json</a></li>",
  "<li>目录页面：<a href=\"/v1/plugins\">/v1/plugins</a></li>",
  "</ul>",
  "<p>在 DSH：社区插件市场 → 来源 → 添加标准来源 → 粘贴 <code>" + origin + "/catalog-source.json</code></p>",
  "<p>条目数：" + String(body.items.length) + "；仓库：<a href=\"https://github.com/shenle-geleixiu/dsh-plugin-market-hub\">shenle-geleixiu/dsh-plugin-market-hub</a></p>",
  "</html>",
].join("\n");

await rm(outDir, { recursive: true, force: true });
await mkdir(path.join(outDir, "v1"), { recursive: true });
await writeFile(path.join(outDir, "catalog-source.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
await writeFile(path.join(outDir, "v1", "plugins"), JSON.stringify(body), "utf8");
await writeFile(path.join(outDir, "_headers"), headers, "utf8");
await writeFile(path.join(outDir, "index.html"), indexHtml, "utf8");

console.log(JSON.stringify({
  outDir,
  origin,
  items: body.items.length,
  pageBytes: Buffer.byteLength(JSON.stringify(body), "utf8"),
  manifestBytes: Buffer.byteLength(JSON.stringify(manifest, null, 2), "utf8"),
}, null, 2));
