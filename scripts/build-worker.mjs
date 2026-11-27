#!/usr/bin/env node
/**
 * 生成 Cloudflare Dashboard 单文件 Worker：dist/worker.bundle.mjs
 *
 * 把 lib/runtime.mjs（零依赖纯运行时，含 createWorkerHandler）、
 * dist/catalog.json（目录数据，内联为 const）与入口 export default 合并为一个
 * 不含任何 import / require 的 ES module，可直接粘贴到
 * Cloudflare Dashboard -> Workers & Pages -> Quick Edit -> Deploy。
 *
 * 用法：
 *   node scripts/build-worker.mjs
 * 或作为 build 的一部分（scripts/build.mjs 末尾会自动调用）。
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 把 runtime 的 export 关键字去掉，改成同文件内声明（入口只保留最终 export default）。 */
function inlineRuntime(source) {
  return source
    .replace(/^export\s+(const|let|var|function|class|async function)\s+/gm, "$1 ")
    .replace(/^export\s*\{[^}]*\};?\s*$/gm, "")
    .trim();
}

export async function buildWorkerBundle(root = ROOT) {
  const runtimeSource = await readFile(path.join(root, "lib", "runtime.mjs"), "utf8");
  const catalog = JSON.parse(await readFile(path.join(root, "dist", "catalog.json"), "utf8"));
  const parts = [
    "/**",
    " * DSH Market Hub — Cloudflare Worker 单文件 bundle。",
    " * 由 scripts/build-worker.mjs 自动生成，请勿手改。",
    " *",
    " * 用法：把本文件全文粘贴进 Cloudflare Dashboard -> Workers & Pages ->",
    " * 选择/新建 Worker -> Edit code（Quick Edit）-> Deploy。",
    " * 部署完成后 manifest URL 为 https://<worker>.<subdomain>.workers.dev/catalog-source.json。",
    " *",
    " * 生成时间：" + new Date().toISOString(),
    " * 目录 revision：" + String(catalog.revision),
    " * 条目数：" + String(catalog.items.length),
    " * 选中来源：" + String(catalog.providerId),
    " */",
    "",
    inlineRuntime(runtimeSource),
    "",
    "// 目录数据（构建时内联，零 import）",
    "const catalog = " + JSON.stringify(catalog) + ";",
    "",
    "// Worker 入口：Cloudflare 会调用 default.fetch(request, env, ctx)",
    "export default createWorkerHandler(catalog);",
    "",
  ];
  return parts.join("\n");
}

export function formatBytes(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / (1024 * 1024)).toFixed(2) + " MiB";
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const bundle = await buildWorkerBundle();
  const outputPath = path.join(ROOT, "dist", "worker.bundle.mjs");
  await writeFile(outputPath, bundle, "utf8");
  const bytes = Buffer.byteLength(bundle, "utf8");
  console.log("[build-worker] 已生成 dist/worker.bundle.mjs（" + formatBytes(bytes) + "）");
}
