#!/usr/bin/env node
/**
 * 校验 dist/ 产物是否符合 DSH Community Market 标准来源契约，并验证运行时行为。
 *
 * 校验分三层：
 *   1. JSON Schema（Draft 2020-12 + format assertion）严格校验 manifest 与 provider page；
 *   2. 语义规则：endpoint 形态、defaultLimit <= maxLimit、id 唯一、条目必须可安装/可定位、
 *      分类与文本合法、体积上限、package/repository 身份已归一化；
 *   3. 运行时行为：用 lib/runtime.mjs 模拟 Host 的完整扫描（cursor/limit），
 *      并检查 q 检索、重复 category OR 过滤、非法 cursor 拒绝、分页 total 一致性。
 *
 * 全部通过时退出码为 0，否则为 1。
 */

import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { normalizePackageName, normalizeRepository, sanitizeText } from "./lib/util.mjs";
import { CATEGORY_IDS } from "./lib/normalize.mjs";
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  PROVIDER_ID,
  decodeCursor,
  handlePlugins,
  toProviderItem,
} from "../lib/runtime.mjs";

const require = createRequire(import.meta.url);
const Ajv2020Module = require("ajv/dist/2020.js");
const Ajv2020 = Ajv2020Module.Ajv2020 ?? Ajv2020Module.default ?? Ajv2020Module;
const addFormats = require("ajv-formats");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_JSON_BYTES = 1.5 * 1024 * 1024;

const failures = [];
const checks = [];
function check(scope, ok, message) {
  checks.push({ scope, ok });
  if (!ok) failures.push(scope + "：" + message);
  return ok;
}

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(ROOT, relativePath), "utf8"));
}

function schemaErrors(validate) {
  return (validate.errors ?? [])
    .slice(0, 8)
    .map((error) => (error.instancePath || "/") + " " + error.message + (error.params?.allowedValues ? "（允许：" + error.params.allowedValues.join("/") + "）" : ""))
    .join("；");
}

function loadSchemas() {
  const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: true });
  addFormats(ajv);
  const names = ["catalog-source", "catalog-query", "catalog-provider-page", "catalog-snapshot"];
  const validators = {};
  for (const name of names) {
    const schema = JSON.parse(require("node:fs").readFileSync(path.join(ROOT, "contract", "schemas", name + ".schema.json"), "utf8"));
    validators[name] = ajv.compile(schema);
  }
  return validators;
}

function checkManifest(validators, manifest, label, options) {
  check(label, validators["catalog-source"](manifest), "manifest schema 校验失败：" + schemaErrors(validators["catalog-source"]));
  const endpoint = typeof manifest?.transport?.endpoint === "string" ? manifest.transport.endpoint : "";
  let endpointUrl;
  try {
    endpointUrl = new URL(endpoint);
  } catch {
    endpointUrl = null;
  }
  check(label, endpointUrl !== null, "endpoint 不是合法 URL");
  if (endpointUrl !== null) {
    check(
      label,
      endpointUrl.protocol === "https:" && endpointUrl.username === "" && endpointUrl.password === "" && endpointUrl.port === "" && endpointUrl.search === "" && endpointUrl.hash === "",
      "endpoint 必须是标准 443、无凭据、无 query/fragment 的 HTTPS 地址",
    );
    check(label, endpointUrl.pathname.endsWith("/v1/plugins"), "endpoint path 必须以 /v1/plugins 结尾");
  }
  const query = manifest?.query ?? {};
  check(label, Number.isInteger(query.defaultLimit) && Number.isInteger(query.maxLimit) && query.defaultLimit <= query.maxLimit, "defaultLimit 必须 <= maxLimit");
  check(label, query.maxLimit <= 200, "maxLimit 不得超过 200");
  const supported = Array.isArray(query.supported) ? query.supported : [];
  const sorts = Array.isArray(query.sorts) ? query.sorts : [];
  check(label, !supported.includes("sort") === (sorts.length === 0), "supported 含 sort 与 sorts 非空必须一致");
  if (options?.dynamic === true) {
    for (const field of ["q", "category", "cursor", "limit"]) check(label, supported.includes(field), "动态 manifest 必须声明支持 " + field);
    check(label, query.defaultLimit === DEFAULT_LIMIT && query.maxLimit === MAX_LIMIT, "动态 manifest 的 defaultLimit/maxLimit 与运行时不一致");
  }
  if (options?.static === true) {
    check(label, supported.length === 0, "静态降级 manifest 不应声明任何 query 参数");
  }
  check(label, manifest?.providerId === PROVIDER_ID, "manifest providerId 与运行时不一致");
}

function checkPage(validators, page, label, effectiveLimit) {
  const ok = validators["catalog-provider-page"](page);
  check(label, ok, "provider page schema 校验失败：" + schemaErrors(validators["catalog-provider-page"]));
  const items = Array.isArray(page?.items) ? page.items : [];
  if (Number.isInteger(effectiveLimit)) check(label, items.length <= effectiveLimit, "条目数 " + items.length + " 超过有效 limit " + effectiveLimit);
  check(label, items.length <= 200, "条目数超过 schema 上限 200");
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    if (seen.has(item.id)) check(label, false, "page 内 id 重复：" + item.id);
    seen.add(item.id);
    check(label, item.package !== undefined || item.repository !== undefined, "items/" + index + " 同时缺少 package 与 repository");
    check(label, item.package === undefined || normalizePackageName(item.package.name) === item.package.name, "items/" + index + " package 名未归一化");
    if (item.repository !== undefined) {
      const normalized = normalizeRepository(item.repository);
      check(label, normalized !== null && normalized.url === item.repository.url, "items/" + index + " repository.url 未归一化");
    }
  }
  return items;
}

function collectScanPages(catalog, validators, label) {
  const ids = new Set();
  let cursor;
  let pages = 0;
  let total;
  while (true) {
    const params = new URLSearchParams({ limit: "100" });
    if (cursor !== undefined) params.set("cursor", cursor);
    const response = handlePlugins(catalog, params);
    if (!check(label, response.status === 200, "完整扫描第 " + (pages + 1) + " 页返回 " + response.status)) break;
    const items = checkPage(validators, response.body, label + " 扫描页 " + (pages + 1), 100);
    pages += 1;
    if (total === undefined) total = response.body.page.total;
    else check(label, response.body.page.total === total, "分页 total 在扫描过程中发生变化");
    for (const item of items) {
      if (ids.has(item.id)) check(label, false, "跨页出现重复 id：" + item.id);
      ids.add(item.id);
    }
    cursor = response.body.page.nextCursor;
    if (cursor === undefined) break;
    check(label, /^[A-Za-z0-9_-]+$/u.test(cursor), "cursor 必须是不透明的 base64url 字符串");
    check(label, decodeCursor(cursor) !== null, "cursor 可以被解码");
    if (pages > 100) {
      check(label, false, "扫描页数超过 100，分页可能无法终止");
      break;
    }
  }
  check(label, total === ids.size, "page.total（" + String(total) + "）与扫描到的条目数（" + String(ids.size) + "）不一致");
  check(label, pages >= 1, "至少应有一页");
  return { pages, items: ids.size, total };
}

function checkRuntime(catalog, validators, label) {
  // 默认查询
  const defaultResponse = handlePlugins(catalog, new URLSearchParams());
  check(label, defaultResponse.status === 200, "默认查询返回 " + defaultResponse.status);
  checkPage(validators, defaultResponse.body, label + " 默认查询", DEFAULT_LIMIT);
  check(label, defaultResponse.body.items.length === Math.min(DEFAULT_LIMIT, catalog.items.length), "默认查询条目数应等于 min(defaultLimit, total)");
  check(label, defaultResponse.body.page.total === catalog.items.length, "默认查询 total 应等于目录条目数");
  // 完整扫描（Host 发现页行为）
  const scan = collectScanPages(catalog, validators, label + " 完整扫描");
  check(label, scan.total === catalog.items.length, "扫描条目数应等于目录条目数");
  // limit 边界
  const maxResponse = handlePlugins(catalog, new URLSearchParams({ limit: "200" }));
  check(label, maxResponse.status === 200 && maxResponse.body.items.length <= 200, "limit=200 应返回不超过 200 条");
  const limitResponse = handlePlugins(catalog, new URLSearchParams({ limit: "3" }));
  check(label, limitResponse.status === 200 && limitResponse.body.items.length === 3, "limit=3 应返回 3 条");
  // q 搜索
  const firstItem = catalog.items[0];
  const needle = String(firstItem.displayName).split(" ")[0].slice(0, 6);
  const searchResponse = handlePlugins(catalog, new URLSearchParams({ q: needle, limit: "50" }));
  check(label, searchResponse.status === 200, "q 查询返回 " + searchResponse.status);
  checkPage(validators, searchResponse.body, label + " q 查询", 50);
  check(label, searchResponse.body.page.total <= catalog.items.length, "q 查询 total 不应超过目录总数");
  check(label, searchResponse.body.items.some((item) => item.id === firstItem.id), "q 查询应命中已存在的条目（q=" + needle + "）");
  // category OR 过滤
  const category = Array.isArray(firstItem.categories) && firstItem.categories.length > 0 ? firstItem.categories[0] : "ui";
  const categoryResponse = handlePlugins(catalog, new URLSearchParams([["category", category], ["limit", "50"]]));
  check(label, categoryResponse.status === 200, "category 查询返回 " + categoryResponse.status);
  checkPage(validators, categoryResponse.body, label + " category 查询", 50);
  check(label, categoryResponse.body.items.every((item) => Array.isArray(item.categories) && item.categories.includes(category)), "category 过滤结果不匹配");
  // 非法参数
  check(label, handlePlugins(catalog, new URLSearchParams({ limit: "0" })).status === 400, "limit=0 应被拒绝");
  check(label, handlePlugins(catalog, new URLSearchParams({ limit: "abc" })).status === 400, "limit=abc 应被拒绝");
  check(label, handlePlugins(catalog, new URLSearchParams({ cursor: "not-a-cursor" })).status === 400, "非法 cursor 应被拒绝");
  const firstCursor = scan.total > 100 ? decodeScanFirstCursor(catalog) : undefined;
  if (firstCursor !== undefined) {
    const mismatch = handlePlugins(catalog, new URLSearchParams({ cursor: firstCursor, q: "definitely-no-match-xyz" }));
    check(label, mismatch.status === 400 && mismatch.body.code === "cursor-query-mismatch", "cursor 与过滤条件不匹配时应拒绝");
  }
  return { scan, defaultTotal: defaultResponse.body.page.total };
}

function decodeScanFirstCursor(catalog) {
  const response = handlePlugins(catalog, new URLSearchParams({ limit: "100" }));
  return response.body.page.nextCursor;
}

function checkCatalogBusiness(catalog, validators, config) {
  const label = "dist/catalog.json";
  check(label, catalog.schemaVersion === "1.0.0", "schemaVersion 必须是 1.0.0");
  check(label, catalog.providerId === PROVIDER_ID, "providerId 与运行时不一致");
  check(label, /^sha256:[0-9a-f]{64}$/u.test(String(catalog.revision)), "revision 必须是 sha256 摘要");
  check(label, !Number.isNaN(Date.parse(String(catalog.generatedAt))), "generatedAt 必须是合法时间");
  const minItems = Number(config.minItems ?? 200);
  const maxItems = Number(config.maxItems ?? 600);
  check(label, Array.isArray(catalog.items), "items 必须是数组");
  const items = catalog.items;
  check(label, items.length >= minItems && items.length <= maxItems, "条目数 " + items.length + " 不在 " + minItems + "–" + maxItems + " 区间");
  const ids = new Set();
  const categoryIds = new Set(CATEGORY_IDS);
  for (const [index, item] of items.entries()) {
    check(label, typeof item.id === "string" && item.id.length > 0, "items/" + index + " 缺少 id");
    if (ids.has(item.id)) check(label, false, "目录内 id 重复：" + item.id);
    ids.add(item.id);
    check(label, item.package !== undefined || item.repository !== undefined, "items/" + index + " 缺少 package/repository");
    check(label, Array.isArray(item.categories) && item.categories.length > 0, "items/" + index + " 缺少分类");
    for (const category of item.categories ?? []) {
      check(label, categoryIds.has(category), "items/" + index + " 使用了不稳定的分类 ID：" + category);
    }
    for (const field of ["name", "displayName", "summary", "description"]) {
      if (item[field] === undefined) continue;
      check(label, typeof item[field] === "string" && sanitizeText(item[field], 100_000) === item[field], "items/" + index + " " + field + " 含控制字符或多余空白");
    }
    check(label, sanitizeText(item.summary, 1000).length > 0, "items/" + index + " summary 为空");
    if (item.package !== undefined) {
      check(label, item.package.registry === "npm" && normalizePackageName(item.package.name) === item.package.name, "items/" + index + " package 身份不合法");
    }
    if (item.repository !== undefined) {
      const normalized = normalizeRepository(item.repository);
      check(label, normalized !== null && normalized.url === item.repository.url, "items/" + index + " repository 未归一化");
    }
  }
  const categories = Array.isArray(catalog.categories) ? catalog.categories : [];
  check(label, categories.length > 0, "缺少分类统计");
  for (const entry of categories) {
    check(label, categoryIds.has(entry.id), "分类统计出现未知分类 " + entry.id);
    check(label, entry.count === items.filter((item) => item.categories.includes(entry.id)).length, "分类统计计数与条目不一致：" + entry.id);
  }
  // 逐块用 provider-page schema 严格校验所有目录条目（每块 200 条）
  for (let offset = 0; offset < items.length; offset += 200) {
    const chunk = items.slice(offset, offset + 200).map(toProviderItem);
    const page = { schemaVersion: "1.0.0", generatedAt: catalog.generatedAt, revision: catalog.revision, items: chunk, page: {} };
    check(label, validators["catalog-provider-page"](page), "目录条目块 " + offset + " schema 校验失败：" + schemaErrors(validators["catalog-provider-page"]));
  }
  const seenProvider = new Set();
  for (const item of items) seenProvider.add(item.id);
  check(label, seenProvider.size === items.length, "目录内 provider id 必须唯一");
}

async function main() {
  const startedAt = Date.now();
  const validators = loadSchemas();
  const config = await readJson("data/sources.json");

  // 1. 契约示例 fixture 自检（确保证书与 schema 本身可用）
  const examples = [
    ["contract/examples/catalog-source.example.json", "catalog-source", []],
    ["contract/examples/catalog-query.example.json", "catalog-query", []],
    ["contract/examples/catalog-provider-page.minimal.example.json", "catalog-provider-page", []],
    ["contract/examples/catalog-provider-page.example.json", "catalog-provider-page", []],
    ["contract/examples/catalog-snapshot.example.json", "catalog-snapshot", []],
  ];
  for (const [relativePath, schemaName] of examples) {
    const fixture = await readJson(relativePath);
    check(relativePath, validators[schemaName](fixture), "契约 fixture 未通过 schema 校验：" + schemaErrors(validators[schemaName]));
  }
  console.log("[validate] 契约 fixture 自检完成");

  // 2. manifest
  const manifest = await readJson("dist/catalog-source.json");
  checkManifest(validators, manifest, "dist/catalog-source.json", { dynamic: true });
  const staticManifest = await readJson("dist/catalog-source.static.json");
  checkManifest(validators, staticManifest, "dist/catalog-source.static.json", { static: true });
  console.log("[validate] manifest 校验完成");

  // 3. 静态 provider page
  const staticPageText = await readFile(path.join(ROOT, "dist", "v1", "plugins"), "utf8");
  check("dist/v1/plugins", Buffer.byteLength(staticPageText, "utf8") < MAX_JSON_BYTES, "静态 page 体积超过 1.5 MiB");
  let staticPage;
  try {
    staticPage = JSON.parse(staticPageText);
  } catch (error) {
    check("dist/v1/plugins", false, "不是合法 JSON：" + String(error?.message ?? error));
    staticPage = null;
  }
  if (staticPage !== null) {
    check("dist/v1/plugins", staticPage.schemaVersion === "1.0.0", "静态 page schemaVersion 必须是 1.0.0");
    checkPage(validators, staticPage, "dist/v1/plugins", staticManifest.query.defaultLimit);
  }
  console.log("[validate] 静态 provider page 校验完成");

  // 4. 目录业务规则 + 运行时行为
  const catalogText = await readFile(path.join(ROOT, "dist", "catalog.json"), "utf8");
  check("dist/catalog.json", Buffer.byteLength(catalogText, "utf8") < MAX_JSON_BYTES, "catalog.json 体积超过 1.5 MiB");
  const catalog = JSON.parse(catalogText);
  checkCatalogBusiness(catalog, validators, config);
  console.log("[validate] 目录业务规则校验完成");
  const runtime = checkRuntime(catalog, validators, "运行时");
  console.log("[validate] 运行时行为校验完成（完整扫描 " + String(runtime.scan.pages) + " 页 / " + String(runtime.scan.items) + " 条）");

  // 5. catalog.mjs 与 catalog.json 一致
  const catalogModuleText = await readFile(path.join(ROOT, "dist", "catalog.mjs"), "utf8");
  const moduleMatch = /export default\s+([\s\S]*?);\s*$/u.exec(catalogModuleText);
  check("dist/catalog.mjs", moduleMatch !== null, "catalog.mjs 不是预期的 ESM 形状（缺少 export default ...;）");
  if (moduleMatch !== null) {
    check("dist/catalog.mjs", moduleMatch[1].trim() === JSON.stringify(catalog), "catalog.mjs 与 catalog.json 内容不一致");
  }

  // 6. Cloudflare Dashboard 单文件 Worker bundle
  const bundlePath = path.join(ROOT, "dist", "worker.bundle.mjs");
  let bundleText = null;
  try {
    bundleText = await readFile(bundlePath, "utf8");
  } catch (error) {
    check("dist/worker.bundle.mjs", false, "缺少单文件 Worker bundle：" + String(error?.message ?? error));
  }
  if (bundleText !== null) {
    const bundleBytes = Buffer.byteLength(bundleText, "utf8");
    check("dist/worker.bundle.mjs", bundleBytes < 3 * 1024 * 1024, "单文件 Worker 体积超过 3 MiB：" + bundleBytes);
    check("dist/worker.bundle.mjs", !/^\s*import\s/mu.test(bundleText), "单文件 Worker 不应包含 import 语句");
    check("dist/worker.bundle.mjs", !/\brequire\s*\(/u.test(bundleText), "单文件 Worker 不应包含 require()");
    check("dist/worker.bundle.mjs", bundleText.includes("export default createWorkerHandler(catalog);"), "单文件 Worker 缺少 export default 入口");
    check("dist/worker.bundle.mjs", bundleText.includes("const catalog = {"), "单文件 Worker 未内联目录数据");
    check("dist/worker.bundle.mjs", bundleText.includes(PROVIDER_ID), "单文件 Worker 的 providerId 与运行时不一致");
    const bundleModule = await import(pathToFileURL(bundlePath).href + "?t=" + Date.now());
    check("dist/worker.bundle.mjs", typeof bundleModule.default?.fetch === "function", "单文件 Worker 默认导出缺少 fetch");
    const pageResponse = await bundleModule.default.fetch(new Request("https://dsh-market-hub.example.workers.dev/v1/plugins?limit=3"), {});
    check("dist/worker.bundle.mjs", pageResponse.status === 200, "单文件 Worker /v1/plugins 返回 " + pageResponse.status);
    check("dist/worker.bundle.mjs", /^application\/json/u.test(pageResponse.headers.get("content-type") ?? ""), "单文件 Worker content-type 不是 application/json");
    const pageBody = await pageResponse.json();
    checkPage(validators, pageBody, "dist/worker.bundle.mjs 运行时 page", 3);
    const manifestResponse = await bundleModule.default.fetch(new Request("https://dsh-market-hub.example.workers.dev/catalog-source.json"), {});
    const manifestBody = await manifestResponse.json();
    check("dist/worker.bundle.mjs", manifestBody.providerId === PROVIDER_ID, "单文件 Worker manifest providerId 不一致");
    check("dist/worker.bundle.mjs", manifestBody.name === "DSH Plugin Market Hub", "单文件 Worker manifest name 必须是 DSH Plugin Market Hub");
    check("dist/worker.bundle.mjs", manifestBody.transport.endpoint === "https://dsh-market-hub.example.workers.dev/v1/plugins", "单文件 Worker endpoint 未按请求 origin 生成");
  }

  console.log("[validate] 单文件 Worker bundle 校验完成（dist/worker.bundle.mjs）");

  // 7. 体积与开关
  check("dist/catalog-source.json", Buffer.byteLength(JSON.stringify(manifest, null, 2), "utf8") < MAX_JSON_BYTES, "manifest 体积超过 1.5 MiB");

  const failedChecks = checks.filter((entry) => entry.ok === false);
  const passed = checks.length - failedChecks.length;
  console.log("");
  console.log("[validate] 共 " + String(checks.length) + " 项检查，" + String(passed) + " 项通过，" + String(failedChecks.length) + " 项失败，耗时 " + ((Date.now() - startedAt) / 1000).toFixed(1) + "s");
  if (failures.length > 0) {
    console.log("");
    console.log("失败详情：");
    for (const failure of failures) console.log("  - " + failure);
    process.exitCode = 1;
    return;
  }
  console.log("[validate] 全部通过 ✅");
}

await main().catch((error) => {
  console.log("[validate] 致命错误：" + String(error?.stack ?? error));
  process.exitCode = 1;
});