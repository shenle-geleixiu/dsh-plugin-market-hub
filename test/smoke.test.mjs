/**
 * 端到端冒烟测试：node --test test/
 *
 * 覆盖：
 *   - preview HTTP 服务的 manifest / provider page Content-Type 与结构
 *   - Host 同源推导（Host 头 + x-forwarded-proto）与 CATALOG_ORIGIN 覆盖
 *   - cursor 分页、q 搜索、category OR 过滤、非法 cursor 拒绝
 *   - Cloudflare Worker 模块的等价行为（直接调用 export default.fetch）
 *   - 静态降级 manifest / 静态 page 可用
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test, before, after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const Ajv2020Module = require("ajv/dist/2020.js");
const Ajv2020 = Ajv2020Module.Ajv2020 ?? Ajv2020Module.default ?? Ajv2020Module;
const addFormats = require("ajv-formats");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_PATH = path.join(ROOT, "dist", "catalog.json");
const MANIFEST_PATH = path.join(ROOT, "dist", "catalog-source.json");
const STATIC_MANIFEST_PATH = path.join(ROOT, "dist", "catalog-source.static.json");
const STATIC_PAGE_PATH = path.join(ROOT, "dist", "v1", "plugins");
const PORT = 8971;
const OVERRIDE_PORT = 8972;
const BASE = "http://127.0.0.1:" + String(PORT);
const OVERRIDE_BASE = "http://127.0.0.1:" + String(OVERRIDE_PORT);
const OVERRIDE_ORIGIN = "https://catalog.example.com";

const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: true });
addFormats(ajv);
const schemaSource = JSON.parse(require("node:fs").readFileSync(path.join(ROOT, "contract", "schemas", "catalog-source.schema.json"), "utf8"));
const schemaPage = JSON.parse(require("node:fs").readFileSync(path.join(ROOT, "contract", "schemas", "catalog-provider-page.schema.json"), "utf8"));
const validateSource = ajv.compile(schemaSource);
const validatePage = ajv.compile(schemaPage);

let catalog;
let server;
let overrideServer;

function requireDist() {
  assert.ok(existsSync(CATALOG_PATH), "缺少 dist/catalog.json，请先运行 npm run build");
}

async function loadCatalog() {
  if (catalog === undefined) catalog = JSON.parse(await readFile(CATALOG_PATH, "utf8"));
  return catalog;
}

function spawnPreview(port, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, "server", "preview.mjs")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", (chunk) => process.stderr.write("[preview stderr] " + String(chunk)));
  return child;
}

async function waitForHealth(base, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + "/health");
      if (response.ok) return await response.json();
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("预览服务器未在 " + timeoutMs + "ms 内就绪：" + String(lastError?.message ?? lastError));
}

function assertJsonResponse(response, expectedStatus = 200) {
  assert.equal(response.status, expectedStatus);
  const contentType = response.headers.get("content-type") ?? "";
  assert.match(contentType, /^application\/json; charset=utf-8$/u);
}

function assertValidPage(page, effectiveLimit) {
  assert.ok(validatePage(page), "provider page schema 校验失败：" + ajv.errorsText(validatePage.errors));
  assert.ok(page.items.length <= effectiveLimit, "条目数超过有效 limit");
  const ids = new Set();
  for (const item of page.items) {
    assert.ok(item.package !== undefined || item.repository !== undefined, "条目必须声明 package 或 repository");
    assert.ok(!ids.has(item.id), "页内 id 重复：" + item.id);
    ids.add(item.id);
  }
}

before(async () => {
  if (!existsSync(CATALOG_PATH)) return;
  server = spawnPreview(PORT);
  overrideServer = spawnPreview(OVERRIDE_PORT, { CATALOG_ORIGIN: OVERRIDE_ORIGIN });
  await waitForHealth(BASE);
  await waitForHealth(OVERRIDE_BASE);
});

after(() => {
  for (const child of [server, overrideServer]) {
    if (child !== undefined && child.exitCode === null) child.kill();
  }
});

test("契约 schema 与 dist 产物存在", async () => {
  requireDist();
  assert.ok(existsSync(MANIFEST_PATH), "缺少 dist/catalog-source.json");
  assert.ok(existsSync(STATIC_MANIFEST_PATH), "缺少 dist/catalog-source.static.json");
  assert.ok(existsSync(STATIC_PAGE_PATH), "缺少 dist/v1/plugins");
  const manifest = JSON.parse(await readFile(MANIFEST_PATH, "utf8"));
  assert.ok(validateSource(manifest), ajv.errorsText(validateSource.errors));
});

test("preview：manifest Content-Type 正确且 endpoint 与请求 origin 同源", async () => {
  requireDist();
  const response = await fetch(BASE + "/catalog-source.json");
  assertJsonResponse(response);
  const manifest = await response.json();
  // 本地 http origin 不满足契约的 https 要求（生产必须 https），这里只校验结构；
  // 后面的 x-forwarded-proto / CATALOG_ORIGIN 用例会用 https origin 跑完整 schema 校验。
  assert.equal(manifest.manifestVersion, "1.0.0");
  assert.equal(manifest.transport.kind, "https-json");
  assert.equal(manifest.transport.method, "GET");
  assert.equal(manifest.transport.endpoint, BASE + "/v1/plugins");
  assert.equal(manifest.attribution.name, "dsh-market-hub");
  for (const field of ["q", "category", "cursor", "limit"]) assert.ok(manifest.query.supported.includes(field));
  assert.equal(manifest.query.defaultLimit, 50);
  assert.equal(manifest.query.maxLimit, 200);
});

test("preview：x-forwarded-proto 推导出 https endpoint", async () => {
  requireDist();
  const response = await fetch(BASE + "/catalog-source.json", {
    headers: { "x-forwarded-proto": "https", "x-forwarded-host": "market.example.org" },
  });
  assertJsonResponse(response);
  const manifest = await response.json();
  assert.equal(manifest.transport.endpoint, "https://market.example.org/v1/plugins");
  assert.ok(validateSource(manifest), ajv.errorsText(validateSource.errors));
});

test("preview：CATALOG_ORIGIN 覆盖 manifest origin", async () => {
  requireDist();
  const response = await fetch(OVERRIDE_BASE + "/catalog-source.json");
  assertJsonResponse(response);
  const manifest = await response.json();
  assert.equal(manifest.transport.endpoint, OVERRIDE_ORIGIN + "/v1/plugins");
  assert.ok(validateSource(manifest), ajv.errorsText(validateSource.errors));
});

test("preview：provider page 默认页、limit 与 cursor 分页", async () => {
  requireDist();
  const catalogValue = await loadCatalog();
  const first = await fetch(BASE + "/v1/plugins");
  assertJsonResponse(first);
  const firstPage = await first.json();
  assertValidPage(firstPage, 50);
  assert.equal(firstPage.page.total, catalogValue.items.length);
  assert.equal(firstPage.items.length, 50);
  assert.ok(typeof firstPage.page.nextCursor === "string");
  assert.match(firstPage.page.nextCursor, /^[A-Za-z0-9_-]+$/u);

  // cursor 只绑定过滤条件，不绑定 limit，因此换页大小后仍然有效
  const next = await fetch(BASE + "/v1/plugins?limit=7&cursor=" + encodeURIComponent(firstPage.page.nextCursor));
  assertJsonResponse(next);
  const nextPage = await next.json();
  assertValidPage(nextPage, 7);
  assert.equal(nextPage.items.length, 7);
  const firstIds = new Set(firstPage.items.map((item) => item.id));
  for (const item of nextPage.items) assert.ok(!firstIds.has(item.id), "分页不应重复条目");
});

test("preview：q 子串搜索", async () => {
  requireDist();
  const catalogValue = await loadCatalog();
  const needle = String(catalogValue.items[0].displayName).split(" ")[0].slice(0, 5).toLowerCase();
  const response = await fetch(BASE + "/v1/plugins?q=" + encodeURIComponent(needle) + "&limit=20");
  assertJsonResponse(response);
  const page = await response.json();
  assertValidPage(page, 20);
  assert.ok(page.page.total <= catalogValue.items.length);
  assert.ok(page.page.total > 0, "q 搜索应有命中");
});

test("preview：重复 category 为 OR 过滤", async () => {
  requireDist();
  const response = await fetch(BASE + "/v1/plugins?category=ui&category=theme&limit=10");
  assertJsonResponse(response);
  const page = await response.json();
  assertValidPage(page, 10);
  for (const item of page.items) {
    assert.ok(item.categories.includes("ui") || item.categories.includes("theme"), "category OR 过滤结果不匹配");
  }
});

test("preview：非法 cursor 与非法 limit 返回 400", async () => {
  requireDist();
  const badCursor = await fetch(BASE + "/v1/plugins?cursor=" + encodeURIComponent("not-a-cursor"));
  assert.equal(badCursor.status, 400);
  assert.match(badCursor.headers.get("content-type") ?? "", /^application\/json/u);
  const badLimit = await fetch(BASE + "/v1/plugins?limit=0");
  assert.equal(badLimit.status, 400);
});

test("preview：cursor 绑定过滤条件（换 q 后失效）", async () => {
  requireDist();
  const first = await fetch(BASE + "/v1/plugins?limit=5&q=" + encodeURIComponent("dsh"));
  assertJsonResponse(first);
  const page = await first.json();
  if (page.page.nextCursor === undefined) return;
  const changed = await fetch(BASE + "/v1/plugins?limit=5&q=" + encodeURIComponent("memory") + "&cursor=" + encodeURIComponent(page.page.nextCursor));
  assert.equal(changed.status, 400);
  const body = await changed.json();
  assert.equal(body.code, "cursor-query-mismatch");
});

test("preview：静态降级产物可直接校验", async () => {
  requireDist();
  const manifest = JSON.parse(await readFile(STATIC_MANIFEST_PATH, "utf8"));
  assert.ok(validateSource(manifest), ajv.errorsText(validateSource.errors));
  assert.deepEqual(manifest.query.supported, []);
  const page = JSON.parse(await readFile(STATIC_PAGE_PATH, "utf8"));
  assertValidPage(page, manifest.query.defaultLimit);
});

test("worker：与 preview 等价（manifest / page / health / 404）", async () => {
  requireDist();
  const worker = (await import(pathToFileURL(path.join(ROOT, "worker", "index.mjs")).href)).default;
  const manifestResponse = await worker.fetch(new Request("https://catalog.example.com/catalog-source.json"), {});
  assert.equal(manifestResponse.status, 200);
  assert.match(manifestResponse.headers.get("content-type") ?? "", /^application\/json/u);
  const manifest = await manifestResponse.json();
  assert.ok(validateSource(manifest), ajv.errorsText(validateSource.errors));
  assert.equal(manifest.transport.endpoint, "https://catalog.example.com/v1/plugins");

  const pageResponse = await worker.fetch(new Request("https://catalog.example.com/v1/plugins?limit=3"), {});
  assert.equal(pageResponse.status, 200);
  const page = await pageResponse.json();
  assertValidPage(page, 3);
  assert.equal(page.items.length, 3);

  const healthResponse = await worker.fetch(new Request("https://catalog.example.com/health"), {});
  assert.equal(healthResponse.status, 200);
  const missing = await worker.fetch(new Request("https://catalog.example.com/nope"), {});
  assert.equal(missing.status, 404);
});