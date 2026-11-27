#!/usr/bin/env node
/**
 * 构建 DSH Community Market 标准来源：
 *   抓取 -> 归一化 -> 去重 -> 分类 -> 打分挑选 -> 生成 dist/ 与 BUILD-REPORT.md
 *
 * 用法：
 *   node scripts/build.mjs
 *   node scripts/build.mjs --origin https://dsh-market-hub.example.workers.dev
 *   node scripts/build.mjs --offline           使用 .cache/last-build.json 重放上次抓取
 *   node scripts/build.mjs --target 360        临时覆盖目标条目数
 *
 * 代理环境（Node >= 24）：
 *   NODE_USE_ENV_PROXY=1 node scripts/build.mjs
 *   node --use-env-proxy scripts/build.mjs
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { FetchCache, Fetcher } from "./lib/fetch.mjs";
import {
  CATEGORY_IDS,
  CATEGORY_LABELS,
  NormalizationSkip,
  normalize1024store,
  normalizeCurated,
  normalizeDshfind,
  normalizeFormat1Index,
  normalizeNpmSearch,
} from "./lib/normalize.mjs";
import { groupAndMerge, selectCatalog } from "./lib/select.mjs";
import { buildWorkerBundle } from "./build-worker.mjs";
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  PROVIDER_ID,
  buildManifest,
  buildStaticManifest,
  toProviderItem,
} from "../lib/runtime.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const CACHE_FILE = path.join(ROOT, ".cache", "last-build.json");
const REPORT_FILE = path.join(ROOT, "BUILD-REPORT.md");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--offline") args.offline = true;
    else if (value === "--origin") args.origin = argv[(index += 1)];
    else if (value === "--target") args.target = Number(argv[(index += 1)]);
    else if (value === "--help" || value === "-h") args.help = true;
  }
  return args;
}

function log(message) {
  process.stdout.write(message + "\n");
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / (1024 * 1024)).toFixed(2) + " MiB";
}

async function readJsonFile(absolutePath) {
  return JSON.parse(await readFile(absolutePath, "utf8"));
}

async function loadConfig() {
  const config = await readJsonFile(path.join(ROOT, "data", "sources.json"));
  if (!Array.isArray(config.sources)) throw new Error("data/sources.json 缺少 sources 数组");
  return config;
}

function newStats(id) {
  return {
    id,
    name: id,
    status: "ok",
    requests: 0,
    raw: 0,
    normalized: 0,
    skipped: {},
    errors: [],
    durationMs: 0,
    files: [],
    queries: [],
    pages: [],
    refreshed: 0,
    failed: 0,
    trimmed: 0,
    providerTotal: undefined,
  };
}

function recordSkip(stats, error) {
  const reason = error instanceof NormalizationSkip ? error.reason : "未知错误：" + String(error?.message ?? error);
  stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1;
}

function finalizeStatus(stats) {
  if (stats.errors.length === 0) stats.status = "ok";
  else if (stats.normalized > 0) stats.status = "partial";
  else stats.status = "failed";
}

async function fetchCurated(source, fetcher, stats) {
  const candidates = [];
  for (const relativeFile of source.files ?? []) {
    const absoluteFile = path.join(ROOT, relativeFile);
    if (!existsSync(absoluteFile)) {
      if (relativeFile.startsWith("data/")) throw new Error("缺少必需的精选文件 " + relativeFile);
      log("[curated] 跳过不存在的可选文件 " + relativeFile + "（由研究同事维护）");
      continue;
    }
    const parsed = await readJsonFile(absoluteFile);
    const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items : [];
    stats.files.push({ file: relativeFile, count: entries.length });
    let normalizedInFile = 0;
    for (const entry of entries) {
      try {
        candidates.push(normalizeCurated(entry, source));
        normalizedInFile += 1;
      } catch (error) {
        recordSkip(stats, error);
      }
    }
    stats.normalized += normalizedInFile;
  }
  return candidates;
}

async function enrichCuratedVersions(items, fetcher, stats) {
  for (const item of items) {
    if (item.curated !== true || item.package === undefined) continue;
    const url = "https://registry.npmjs.org/" + encodeURIComponent(item.package.name) + "/latest";
    try {
      const latest = await fetcher.getJson(url, "npm-latest:" + item.package.name);
      if (latest && typeof latest.version === "string" && latest.version.length > 0) item.latestVersion = latest.version;
      if (latest && typeof latest.license === "string" && latest.license.length > 0) item.license = latest.license;
      if (typeof item.description !== "string" && typeof latest?.description === "string") item.description = latest.description.slice(0, 2000);
      stats.refreshed += 1;
    } catch (error) {
      stats.failed += 1;
      stats.errors.push(item.package.name + ": " + String(error?.message ?? error));
    }
  }
}

async function fetch1024store(source, fetcher, stats) {
  const candidates = [];
  const pageSize = Number(source.pageSize ?? 200);
  const maxPages = Number(source.maxPages ?? 4);
  for (let page = 1; page <= maxPages; page += 1) {
    const url =
      source.url + "?page=" + String(page) + "&limit=" + String(pageSize) + "&sort=" + encodeURIComponent(source.sort ?? "installs");
    try {
      const payload = await fetcher.getJson(url, "1024store:page" + String(page));
      stats.requests += 1;
      const plugins = Array.isArray(payload?.plugins) ? payload.plugins : [];
      stats.pages.push({ page, count: plugins.length, total: payload?.total });
      if (payload?.generatedAt !== undefined) stats.providerGeneratedAt = payload.generatedAt;
      for (const raw of plugins) {
        stats.raw += 1;
        try {
          candidates.push(normalize1024store(raw, source));
          stats.normalized += 1;
        } catch (error) {
          recordSkip(stats, error);
        }
      }
      if (plugins.length === 0) break;
    } catch (error) {
      stats.errors.push("page " + String(page) + ": " + String(error?.message ?? error));
      break;
    }
  }
  stats.providerTotal = stats.pages.length > 0 ? stats.pages[0].total : undefined;
  return candidates;
}

async function fetchDshfind(source, fetcher, stats) {
  const candidates = [];
  const pageSize = Number(source.pageSize ?? 100);
  const maxPagesPerQuery = Number(source.maxPagesPerQuery ?? 1);
  for (const queryConfig of source.queries ?? []) {
    let cursor;
    for (let page = 0; page < maxPagesPerQuery; page += 1) {
      const params = ["limit=" + String(pageSize)];
      if (typeof queryConfig.q === "string" && queryConfig.q.length > 0) params.push("q=" + encodeURIComponent(queryConfig.q));
      if (cursor !== undefined) params.push("cursor=" + encodeURIComponent(cursor));
      try {
        const payload = await fetcher.getJson(source.url + "?" + params.join("&"), "dshfind:" + (queryConfig.label ?? "all") + ":" + String(page));
        stats.requests += 1;
        const items = Array.isArray(payload?.items) ? payload.items : [];
        stats.queries.push({ label: queryConfig.label ?? queryConfig.q, page, count: items.length, total: payload?.page?.total });
        for (const raw of items) {
          stats.raw += 1;
          try {
            candidates.push(normalizeDshfind(raw, source));
            stats.normalized += 1;
          } catch (error) {
            recordSkip(stats, error);
          }
        }
        cursor = payload?.page?.nextCursor;
        if (cursor === undefined) break;
      } catch (error) {
        stats.errors.push((queryConfig.label ?? "query") + ": " + String(error?.message ?? error));
        break;
      }
    }
  }
  return candidates;
}

function preferScore(item, pattern) {
  if (!(pattern instanceof RegExp)) return 0;
  let score = 0;
  if (pattern.test(item.name)) score += 2;
  if (pattern.test(item.displayName)) score += 1;
  return score;
}

function format1SortValue(item, sortBy) {
  if (sortBy === "stars") return item.stats.stars ?? 0;
  if (sortBy === "updated") return Date.parse(item.updatedAt ?? "") || 0;
  return 0;
}

async function fetchFormat1Index(source, fetcher, stats) {
  const payload = await fetcher.getJson(source.url, source.id + ":index");
  stats.requests += 1;
  const entries = Array.isArray(payload?.plugins) ? payload.plugins : [];
  stats.providerTotal = entries.length;
  stats.pages.push({ page: 1, count: entries.length, total: entries.length });
  const normalized = [];
  for (const raw of entries) {
    stats.raw += 1;
    try {
      normalized.push(normalizeFormat1Index(raw, source));
      stats.normalized += 1;
    } catch (error) {
      recordSkip(stats, error);
    }
  }
  const sorted = normalized.slice().sort((left, right) => format1SortValue(right, source.sortBy) - format1SortValue(left, source.sortBy));
  const limited = Number.isFinite(source.maxItems) ? sorted.slice(0, source.maxItems) : sorted;
  stats.trimmed += sorted.length - limited.length;
  log("[format1] " + source.id + " 原始 " + String(entries.length) + " 条，归一化 " + String(normalized.length) + " 条，按 " + String(source.sortBy ?? "stars") + " 取前 " + String(limited.length) + " 条");
  return limited;
}

async function fetchNpmSearch(source, fetcher, stats) {
  const candidates = [];
  for (const queryConfig of source.queries ?? []) {
    const url =
      source.url + "?text=" + encodeURIComponent(queryConfig.text) + "&size=" + String(Number(queryConfig.size ?? 250));
    try {
      const payload = await fetcher.getJson(url, "npm-search:" + queryConfig.label);
      stats.requests += 1;
      const objects = Array.isArray(payload?.objects) ? payload.objects : [];
      stats.queries.push({ label: queryConfig.label, count: objects.length, total: payload?.total });
      const pattern = typeof queryConfig.preferNamePattern === "string" ? new RegExp(queryConfig.preferNamePattern, "iu") : null;
      let normalized = [];
      for (const object of objects) {
        stats.raw += 1;
        try {
          normalized.push(normalizeNpmSearch(object, source, queryConfig));
          stats.normalized += 1;
        } catch (error) {
          recordSkip(stats, error);
        }
      }
      if (pattern !== null && Number.isFinite(queryConfig.maxItems) && normalized.length > queryConfig.maxItems) {
        const kept = normalized.length;
        normalized = normalized
          .map((item, index) => ({ item, index, preference: preferScore(item, pattern) }))
          .sort((left, right) => right.preference - left.preference || left.index - right.index)
          .slice(0, queryConfig.maxItems)
          .map((entry) => entry.item);
        stats.trimmed += kept - normalized.length;
        log("[npm-search] 官方查询裁剪核心库 " + String(kept - normalized.length) + " 条，保留 " + String(normalized.length) + " 条");
      }
      candidates.push(...normalized);
    } catch (error) {
      stats.errors.push(queryConfig.label + ": " + String(error?.message ?? error));
    }
  }
  return candidates;
}

function categoryBreakdown(items) {
  return CATEGORY_IDS.map((id) => ({
    id,
    label: CATEGORY_LABELS[id],
    count: items.filter((item) => Array.isArray(item.categories) && item.categories.includes(id)).length,
  })).filter((entry) => entry.count > 0);
}

function renderReport(view) {
  const lines = [];
  lines.push("# 构建报告（BUILD-REPORT.md）");
  lines.push("");
  lines.push("本文件由 node scripts/build.mjs 自动生成，请勿手改。");
  lines.push("");
  lines.push("## 概览");
  lines.push("");
  lines.push("| 项目 | 值 |");
  lines.push("| --- | --- |");
  lines.push("| 构建时间 | " + view.generatedAt + " |");
  lines.push("| providerId | " + PROVIDER_ID + " |");
  lines.push("| 目录 revision | " + view.revision + " |");
  lines.push("| manifest endpoint origin | " + view.origin + " |");
  lines.push("| 最终条目数 | **" + view.items.length + "**（目标 " + view.selection.target + "，允许区间 " + view.minItems + "–" + view.maxItems + "） |");
  lines.push("| 精选固定条目 | " + view.selection.pinned + " |");
  lines.push("| 目录分类数 | " + view.categories.length + " |");
  lines.push("| 构建耗时 | " + (view.durationMs / 1000).toFixed(1) + " s |");
  lines.push("| Node 版本 | " + process.version + " |");
  lines.push("| 抓取模式 | " + (view.offline ? "离线重放（.cache/last-build.json）" : "在线抓取") + " |");
  lines.push("");
  lines.push("### 产物体积");
  lines.push("");
  lines.push("| 文件 | 大小 |");
  lines.push("| --- | --- |");
  for (const entry of view.artifacts) lines.push("| " + entry.path + " | " + formatBytes(entry.bytes) + " |");
  lines.push("| 合计 | " + formatBytes(view.artifacts.reduce((total, entry) => total + entry.bytes, 0)) + " |");
  lines.push("");
  const workerBundle = view.artifacts.find((entry) => entry.path === "dist/worker.bundle.mjs");
  lines.push("### Cloudflare Dashboard 单文件 Worker");
  lines.push("");
  if (workerBundle !== undefined) {
    lines.push("- 单文件版本：dist/worker.bundle.mjs（" + formatBytes(workerBundle.bytes) + "，上限 3 MiB）；");
    lines.push("- 用法：把该文件全文粘贴到 Cloudflare Dashboard -> Workers & Pages -> 选择或新建 Worker -> Edit code（Quick Edit）-> Deploy；");
    lines.push("- 文件内已内联目录数据与全部运行时，零 import / require，入口为 export default createWorkerHandler(catalog)；");
    lines.push("- 部署完成后 manifest URL 为 https://<worker>.<subdomain>.workers.dev/catalog-source.json，endpoint 由 new URL(request.url).origin 动态生成。");
  } else {
    lines.push("- 本次构建没有生成 dist/worker.bundle.mjs。");
  }
  lines.push("");
  lines.push("## 数据来源");
  lines.push("");
  lines.push("| 来源 | 名称 | 状态 | 请求数 | 原始条目 | 归一化条目 | 跳过 | 最终命中 | 独占 | 耗时 |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const source of view.sourceView) {
    lines.push(
      "| " +
        source.id +
        " | " +
        source.name +
        " | " +
        source.status +
        " | " +
        String(source.requests) +
        " | " +
        String(source.raw) +
        " | " +
        String(source.normalized) +
        " | " +
        String(Object.values(source.skipped).reduce((sum, count) => sum + count, 0)) +
        " | " +
        String(source.hit) +
        " | " +
        String(source.primary) +
        " | " +
        (source.durationMs / 1000).toFixed(1) +
        " s |",
    );
  }
  lines.push("");
  lines.push("「最终命中」表示最终目录里至少带该来源标记的条目数（多来源条目会重复计数），「独占」按精选 > 1024Store > dshfind > npm-search 的优先级取主来源。");
  lines.push("");
  lines.push("## 去重与筛选");
  lines.push("");
  lines.push("| 指标 | 值 |");
  lines.push("| --- | --- |");
  lines.push("| 归一化候选总数 | " + view.candidateCount + " |");
  lines.push("| 去重后合并条目 | " + view.mergedCount + " |");
  lines.push("| 去重丢弃（重复条目） | " + (view.candidateCount - view.mergedCount) + " |");
  lines.push("| 归一化跳过（缺身份/文本非法等） | " + view.skippedTotal + " |");
  lines.push("| 上游候选裁剪（官方核心库过滤 + format-1 索引取子集） | " + view.trimmedTotal + " |");
  lines.push("");
  if (view.skipReasons.length > 0) {
    lines.push("归一化跳过原因：");
    lines.push("");
    for (const entry of view.skipReasons) lines.push("- " + entry.reason + "：" + entry.count);
    lines.push("");
  }
  lines.push("## 分类分布");
  lines.push("");
  lines.push("| 分类 ID | 名称 | 条目数 |");
  lines.push("| --- | --- | --- |");
  for (const category of view.categories) lines.push("| " + category.id + " | " + category.label + " | " + String(category.count) + " |");
  lines.push("");
  lines.push("## 抓取细节与错误");
  lines.push("");
  for (const source of view.sourceView) {
    const details = [];
    if (source.pages.length > 0) {
      details.push(
        "分页：" +
          source.pages.map((page) => "第" + String(page.page) + "页 " + String(page.count) + " 条").join("，") +
          (source.providerTotal !== undefined ? "（上游声明共 " + String(source.providerTotal) + " 条）" : ""),
      );
    }
    if (source.queries.length > 0) {
      details.push(
        "查询：" +
          source.queries.map((query) => (query.label ?? "?") + "=" + String(query.count) + (query.total !== undefined ? "/" + String(query.total) : "")).join("，"),
      );
    }
    if (source.files.length > 0) details.push("文件：" + source.files.map((file) => file.file + " " + String(file.count) + " 条").join("，"));
    if (source.refreshed > 0 || source.failed > 0) details.push("npm latest 刷新：" + String(source.refreshed) + " 成功 / " + String(source.failed) + " 失败");
    if (source.errors.length > 0) details.push("错误：" + source.errors.slice(0, 8).join("；"));
    lines.push("- " + source.id + "：" + (details.length > 0 ? details.join("。") : "无额外细节") + "。");
  }
  lines.push("");
  lines.push("## 静态快照与已知限制");
  lines.push("");
  lines.push("- dist/v1/plugins 是静态降级快照，只含 defaultLimit（" + String(DEFAULT_LIMIT) + "）条首页条目；静态文件无法实现 cursor 分页、q 搜索与 category 过滤。");
  lines.push("- 对应地，静态托管请使用 dist/catalog-source.static.json（query.supported 为空）；动态服务（Worker / preview）使用 dist/catalog-source.json（支持 q / category / cursor / limit）。");
  lines.push("- GitHub Pages 和 raw.githubusercontent 对无扩展名文件返回 text/plain 或 application/octet-stream，而 Host 只接受 application/json 或 application/*+json，因此不能直接把 GitHub Pages 当作标准来源 endpoint；本仓库的 Cloudflare Pages _headers 配置可以修正 MIME，但静态快照仍受分页能力限制。");
  lines.push("");
  lines.push("## 复现命令");
  lines.push("");
  lines.push("    node scripts/build.mjs --origin " + view.origin);
  lines.push("    node scripts/validate.mjs");
  lines.push("    node server/preview.mjs");
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const startedAt = Date.now();
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    log("用法：node scripts/build.mjs [--origin <https://host>] [--offline] [--target <n>]");
    return;
  }
  const config = await loadConfig();
  const origin = (args.origin ?? process.env.CATALOG_ORIGIN ?? "https://example.workers.dev").replace(/\/+$/u, "");
  if (!/^https:\/\/(?![^/?#]*@)(?![^/?#]*:)[^#]+$/u.test(origin)) {
    throw new Error("--origin 必须是标准 HTTPS origin（不可带凭据、自定义端口或路径）：" + origin);
  }
  const offline = args.offline === true;
  let cache = new FetchCache();
  if (existsSync(CACHE_FILE)) {
    try {
      cache = FetchCache.fromJSON(await readJsonFile(CACHE_FILE));
      log("[cache] 载入 " + Object.keys(cache.entries).length + " 条历史响应缓存");
    } catch {
      log("[cache] 历史缓存损坏，忽略");
    }
  }
  const fetcher = new Fetcher({
    delayMs: config.fetch?.delayMs ?? 300,
    timeoutMs: config.fetch?.timeoutMs ?? 20000,
    retries: config.fetch?.retries ?? 2,
    userAgent: config.fetch?.userAgent,
    offline,
    cache,
  });
  if (offline) log("[cache] 离线模式：不发起真实网络请求");
  log("[build] origin = " + origin + "，目标条目数 = " + String(args.target ?? config.targetItems));

  const allCandidates = [];
  const sourceStats = [];
  for (const source of config.sources) {
    if (source.enabled !== true) {
      log("[build] 跳过已禁用来源 " + source.id);
      continue;
    }
    const stats = newStats(source.id);
    stats.name = source.name ?? source.id;
    const sourceStart = Date.now();
    let candidates = [];
    try {
      if (source.kind === "curated") {
        candidates = await fetchCurated(source, fetcher, stats);
        if (config.enrichment?.enrichCuratedVersions === true && !offline) {
          await enrichCuratedVersions(candidates, fetcher, stats);
          stats.requests += stats.refreshed + stats.failed;
        }
      } else if (source.kind === "1024store") {
        candidates = await fetch1024store(source, fetcher, stats);
      } else if (source.kind === "dshfind") {
        candidates = await fetchDshfind(source, fetcher, stats);
      } else if (source.kind === "npm-search") {
        candidates = await fetchNpmSearch(source, fetcher, stats);
      } else if (source.kind === "format1-index") {
        candidates = await fetchFormat1Index(source, fetcher, stats);
      } else {
        throw new Error("未知来源类型 " + String(source.kind));
      }
    } catch (error) {
      stats.errors.push(String(error?.message ?? error));
      log("[build] 来源 " + source.id + " 失败：" + String(error?.message ?? error));
    }
    stats.durationMs = Date.now() - sourceStart;
    finalizeStatus(stats);
    sourceStats.push(stats);
    allCandidates.push(...candidates);
    log(
      "[build] " +
        source.id +
        " -> " +
        (stats.status === "ok" ? "OK" : stats.status) +
        "，原始 " +
        String(stats.raw) +
        "，归一化 " +
        String(stats.normalized) +
        "，耗时 " +
        (stats.durationMs / 1000).toFixed(1) +
        "s",
    );
  }

  await mkdir(path.dirname(CACHE_FILE), { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(cache.toJSON()), "utf8");

  if (allCandidates.length === 0) throw new Error("所有来源都没有可用条目，构建中止");

  log("[build] 归一化候选总数 " + String(allCandidates.length) + "，开始去重与打分");
  const merged = groupAndMerge(allCandidates);
  log("[build] 去重后 " + String(merged.length) + " 条（丢弃重复 " + String(allCandidates.length - merged.length) + " 条）");
  const selection = selectCatalog(merged, {
    targetItems: Number(args.target ?? config.targetItems),
    minItems: Number(config.minItems ?? 200),
    maxItems: Number(config.maxItems ?? 600),
    sources: config.sources,
    now: Date.now(),
  });
  log("[build] 挑选 " + String(selection.items.length) + " 条（精选 " + String(selection.selection.pinned) + "）");

  const enabledIds = config.sources.filter((source) => source.enabled === true).map((source) => source.id);
  const primaryMap = new Map();
  for (const item of selection.items) {
    primaryMap.set(
      item.id,
      item.curated && item.sources.includes("curated") ? "curated" : (enabledIds.find((id) => item.sources.includes(id)) ?? item.sources[0] ?? "unknown"),
    );
  }

  const generatedAt = new Date().toISOString();
  const revision = "sha256:" + createHash("sha256").update(JSON.stringify(selection.items)).digest("hex");
  const categories = categoryBreakdown(selection.items);
  const sourceView = sourceStats.map((stats) => ({
    id: stats.id,
    name: stats.name,
    status: stats.status,
    requests: stats.requests,
    raw: stats.raw,
    normalized: stats.normalized,
    skipped: stats.skipped,
    errors: stats.errors,
    durationMs: stats.durationMs,
    pages: stats.pages,
    queries: stats.queries,
    files: stats.files,
    providerTotal: stats.providerTotal,
    refreshed: stats.refreshed,
    failed: stats.failed,
    hit: selection.items.filter((item) => Array.isArray(item.sources) && item.sources.includes(stats.id)).length,
    primary: selection.items.filter((item) => primaryMap.get(item.id) === stats.id).length,
  }));

  const catalog = {
    schemaVersion: "1.0.0",
    providerId: PROVIDER_ID,
    name: "DSH Plugin Market Hub",
    generatedAt,
    revision,
    origin,
    query: {
      supported: ["q", "category", "cursor", "limit"],
      defaultLimit: DEFAULT_LIMIT,
      maxLimit: MAX_LIMIT,
      sorts: [],
    },
    categories,
    sources: sourceView.map((view) => ({
      id: view.id,
      name: view.name,
      status: view.status,
      requests: view.requests,
      raw: view.raw,
      normalized: view.normalized,
      hit: view.hit,
      primary: view.primary,
    })),
    stats: {
      candidates: allCandidates.length,
      merged: merged.length,
      selected: selection.items.length,
      pinned: selection.selection.pinned,
    },
    items: selection.items,
  };

  await mkdir(path.join(DIST, "v1"), { recursive: true });
  const artifacts = [];
  const writeArtifact = async (relativePath, text) => {
    await writeFile(path.join(DIST, relativePath), text, "utf8");
    artifacts.push({ path: "dist/" + relativePath, bytes: Buffer.byteLength(text, "utf8") });
  };
  await writeArtifact("catalog.json", JSON.stringify(catalog, null, 2) + "\n");
  await writeArtifact(
    "catalog.mjs",
    "// 由 scripts/build.mjs 生成，供 Cloudflare Worker 打包使用。请勿手改。\nexport default " + JSON.stringify(catalog) + ";\n",
  );
  await writeArtifact("catalog-source.json", JSON.stringify(buildManifest(catalog, origin), null, 2) + "\n");
  await writeArtifact("catalog-source.static.json", JSON.stringify(buildStaticManifest(catalog, origin), null, 2) + "\n");
  const staticPage = {
    schemaVersion: "1.0.0",
    generatedAt,
    revision,
    items: catalog.items.slice(0, DEFAULT_LIMIT).map(toProviderItem),
    page: {},
  };
  await writeArtifact("v1/plugins", JSON.stringify(staticPage, null, 2) + "\n");
  await writeArtifact(
    "_headers",
    "/*\n  X-Content-Type-Options: nosniff\n\n/v1/plugins\n  Content-Type: application/json; charset=utf-8\n  Cache-Control: public, max-age=60\n\n/catalog-source.json\n  Content-Type: application/json; charset=utf-8\n  Cache-Control: public, max-age=60\n\n/catalog-source.static.json\n  Content-Type: application/json; charset=utf-8\n  Cache-Control: public, max-age=60\n\n/catalog.json\n  Content-Type: application/json; charset=utf-8\n",
  );
  const workerBundleText = await buildWorkerBundle(ROOT);
  await writeArtifact("worker.bundle.mjs", workerBundleText);
  log("[build] 单文件 Worker 已生成：dist/worker.bundle.mjs（" + formatBytes(Buffer.byteLength(workerBundleText, "utf8")) + "）");

  const skipTotals = {};
  for (const stats of sourceStats) {
    for (const [reason, count] of Object.entries(stats.skipped)) skipTotals[reason] = (skipTotals[reason] ?? 0) + count;
  }
  const report = renderReport({
    generatedAt,
    revision,
    origin,
    items: selection.items,
    selection: selection.selection,
    categories,
    sourceView,
    artifacts,
    durationMs: Date.now() - startedAt,
    offline,
    candidateCount: allCandidates.length,
    mergedCount: merged.length,
    skippedTotal: Object.values(skipTotals).reduce((sum, count) => sum + count, 0),
    skipReasons: Object.entries(skipTotals)
      .sort((left, right) => right[1] - left[1])
      .map(([reason, count]) => ({ reason, count })),
    trimmedTotal: sourceStats.reduce((sum, stats) => sum + (stats.trimmed ?? 0), 0),
    minItems: Number(config.minItems ?? 200),
    maxItems: Number(config.maxItems ?? 600),
  });
  await writeFile(REPORT_FILE, report, "utf8");
  log("[build] 已写入 BUILD-REPORT.md");

  const totalBytes = artifacts.reduce((sum, entry) => sum + entry.bytes, 0);
  log("[build] 产物：" + artifacts.map((entry) => entry.path + " " + formatBytes(entry.bytes)).join("，") + "，合计 " + formatBytes(totalBytes));
  const minItems = Number(config.minItems ?? 200);
  if (selection.items.length < minItems) {
    log("[build] 失败：最终条目数 " + String(selection.items.length) + " 少于 minItems " + String(minItems) + "，拒绝发布");
    process.exitCode = 1;
    return;
  }
  log("[build] 完成：共 " + String(selection.items.length) + " 条，耗时 " + ((Date.now() - startedAt) / 1000).toFixed(1) + "s");
}

await main().catch((error) => {
  log("[build] 致命错误：" + String(error?.stack ?? error));
  process.exitCode = 1;
});