/**
 * DSH Community Market 标准来源运行时（纯函数，零 Node 依赖）。
 *
 * server/preview.mjs 与 worker/index.mjs 共用这里的逻辑：
 *   - 生成标准来源 manifest（/catalog-source.json）
 *   - 提供标准 provider page（/v1/plugins），支持 q / category / cursor / limit
 *
 * 约定：
 *   - cursor 是不透明 base64url(JSON)，包含版本、offset 与过滤条件指纹；
 *     过滤条件改变时 cursor 失效，避免把 cursor 复用到不同查询上。
 *   - page.total 是本查询下的完整匹配数；Host 完整扫描会在无过滤条件下
 *     逐页拉取，因此 total 必须与最终条目总数一致。
 */

export const PROVIDER_ID = "io.github.shenle-geleixiu.dsh-market-hub";
export const PROVIDER_NAME = "DSH Plugin Market Hub";
export const PROVIDER_DESCRIPTION =
  "聚合 DSH 1024Store、dshfind、npm 与精选清单的标准目录来源。条目来源由各上游数据源提供，收录不代表安全审核。";
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

const CATEGORY_PATTERN = /^[a-z0-9][a-z0-9._:-]*$/u;
const CAPABILITY_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u;

/** 只输出 provider-page schema 允许的字段，内部统计/来源字段不进入 wire。 */
const PROVIDER_ITEM_FIELDS = [
  "id",
  "name",
  "displayName",
  "summary",
  "description",
  "homepage",
  "latestVersion",
  "license",
  "categories",
  "keywords",
  "repository",
  "installSource",
  "package",
  "publisher",
  "media",
  "capabilities",
  "compatibility",
  "updatedAt",
];

export function toProviderItem(item) {
  const result = {};
  for (const field of PROVIDER_ITEM_FIELDS) {
    if (item[field] !== undefined) result[field] = item[field];
  }
  return result;
}

function encodeBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

function decodeBase64Url(value) {
  const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder().decode(bytes);
}

function fnv1a(value) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * 过滤条件指纹：q 归一化为小写，category/capability 排序后参与计算。
 * limit 不参与指纹——offset 只取决于过滤条件与排序，换页大小时同一个 cursor 仍然有效。
 */
export function queryFingerprint(query) {
  return fnv1a(
    JSON.stringify({
      q: query.q === undefined ? null : query.q.toLowerCase(),
      category: query.category === undefined ? [] : query.category.slice().sort(),
      capability: query.capability === undefined ? [] : query.capability.slice().sort(),
    }),
  );
}

export function encodeCursor(offset, fingerprint) {
  return encodeBase64Url(JSON.stringify({ v: 1, o: offset, f: fingerprint }));
}

export function decodeCursor(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return null;
  try {
    const parsed = JSON.parse(decodeBase64Url(value));
    if (parsed === null || typeof parsed !== "object" || parsed.v !== 1) return null;
    if (!Number.isInteger(parsed.o) || parsed.o < 0) return null;
    if (typeof parsed.f !== "string") return null;
    return { offset: parsed.o, fingerprint: parsed.f };
  } catch {
    return null;
  }
}

function queryError(code, message) {
  return { ok: false, status: 400, body: { error: message, code } };
}

/**
 * 解析并校验标准查询参数。
 * 重复 category 表示 OR 过滤；limit 超过 maxLimit 时收窄（Host 也会在请求前收窄）。
 */
export function parseQuery(searchParams) {
  const query = { limit: DEFAULT_LIMIT };
  const rawLimit = searchParams.get("limit");
  if (rawLimit !== null && rawLimit !== "") {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1) return queryError("invalid-limit", "limit 必须是正整数");
    query.limit = Math.min(parsed, MAX_LIMIT);
  }
  const rawQ = searchParams.get("q");
  if (rawQ !== null) {
    const trimmed = rawQ.trim();
    if (trimmed.length > 200) return queryError("invalid-query", "q 超过 200 个字符");
    if (trimmed.length > 0) query.q = trimmed;
  }
  const categories = searchParams.getAll("category");
  if (categories.length > 0) {
    const normalized = [];
    for (const value of categories) {
      const trimmed = value.trim().toLowerCase();
      if (trimmed.length === 0) continue;
      if (trimmed.length > 64 || !CATEGORY_PATTERN.test(trimmed)) {
        return queryError("invalid-category", "category 不是合法的稳定分类 ID");
      }
      if (!normalized.includes(trimmed)) normalized.push(trimmed);
    }
    if (normalized.length > 20) return queryError("invalid-category", "category 数量超过 20");
    if (normalized.length > 0) query.category = normalized;
  }
  const capabilities = searchParams.getAll("capability");
  if (capabilities.length > 0) {
    const normalized = [];
    for (const value of capabilities) {
      const trimmed = value.trim().toLowerCase();
      if (trimmed.length === 0) continue;
      if (trimmed.length > 96 || !CAPABILITY_PATTERN.test(trimmed)) {
        return queryError("invalid-capability", "capability 不是合法 ID");
      }
      if (!normalized.includes(trimmed)) normalized.push(trimmed);
    }
    if (normalized.length > 32) return queryError("invalid-capability", "capability 数量超过 32");
    if (normalized.length > 0) query.capability = normalized;
  }
  const rawCursor = searchParams.get("cursor");
  if (rawCursor !== null && rawCursor !== "") {
    if (rawCursor.length > 2048) return queryError("invalid-cursor", "cursor 过长");
    query.cursor = rawCursor;
  }
  return { ok: true, query };
}

function itemSearchText(item) {
  return [
    item.name,
    item.displayName,
    item.summary,
    item.description,
    Array.isArray(item.keywords) ? item.keywords.join(" ") : "",
    Array.isArray(item.categories) ? item.categories.join(" ") : "",
    item.publisher?.name,
  ]
    .filter((value) => typeof value === "string" && value.length > 0)
    .join("\n")
    .toLocaleLowerCase("en-US");
}

function matchesQuery(item, query) {
  if (query.category !== undefined && query.category.length > 0) {
    const categories = Array.isArray(item.categories) ? item.categories : [];
    if (!query.category.some((value) => categories.includes(value))) return false;
  }
  if (query.capability !== undefined && query.capability.length > 0) {
    const required = new Set([...(item.capabilities?.required ?? []), ...(item.capabilities?.optional ?? [])]);
    if (query.capability.some((value) => !required.has(value))) return false;
  }
  if (query.q !== undefined) {
    if (!itemSearchText(item).includes(query.q.toLocaleLowerCase("en-US"))) return false;
  }
  return true;
}

/**
 * 处理 GET /v1/plugins。
 * @param {{items: object[], generatedAt: string, revision: string}} catalog
 * @param {URLSearchParams} searchParams
 * @returns {{status: number, body: object}}
 */
export function handlePlugins(catalog, searchParams) {
  const parsed = parseQuery(searchParams);
  if (parsed.ok === false) return { status: parsed.status, body: parsed.body };
  const query = parsed.query;
  const filtered = catalog.items.filter((item) => matchesQuery(item, query));
  const fingerprint = queryFingerprint(query);
  let offset = 0;
  if (query.cursor !== undefined) {
    const decoded = decodeCursor(query.cursor);
    if (decoded === null) return { status: 400, body: { error: "cursor 不合法", code: "invalid-cursor" } };
    if (decoded.fingerprint !== fingerprint) {
      return { status: 400, body: { error: "cursor 与当前过滤条件不匹配", code: "cursor-query-mismatch" } };
    }
    offset = decoded.offset;
  }
  if (offset > filtered.length) offset = filtered.length;
  const windowItems = filtered.slice(offset, offset + query.limit).map(toProviderItem);
  const page = { total: filtered.length };
  if (offset + query.limit < filtered.length) page.nextCursor = encodeCursor(offset + query.limit, fingerprint);
  return {
    status: 200,
    body: {
      schemaVersion: "1.0.0",
      generatedAt: catalog.generatedAt,
      revision: catalog.revision,
      items: windowItems,
      page,
    },
  };
}

function trimOrigin(origin) {
  return origin.endsWith("/") ? origin.slice(0, -1) : origin;
}

/** 标准来源 manifest（动态服务：preview / Cloudflare Worker）。 */
export function buildManifest(catalog, origin) {
  const base = trimOrigin(origin);
  return {
    manifestVersion: "1.0.0",
    providerId: catalog.providerId ?? PROVIDER_ID,
    name: PROVIDER_NAME,
    description: PROVIDER_DESCRIPTION,
    homepage: base + "/",
    attribution: {
      name: "dsh-market-hub",
      url: base + "/",
      notice: "目录元数据由 1024Store / dshfind / npm / 人工精选聚合而成，收录不代表安全审核或官方背书。",
    },
    transport: {
      kind: "https-json",
      endpoint: base + "/v1/plugins",
      method: "GET",
    },
    query: {
      supported: ["q", "category", "cursor", "limit"],
      defaultLimit: DEFAULT_LIMIT,
      maxLimit: MAX_LIMIT,
      sorts: [],
    },
  };
}

/**
 * 静态托管用的降级 manifest：静态文件无法动态分页，
 * 因此不声明任何 query 参数，仅返回 defaultLimit 条首页。
 */
export function buildStaticManifest(catalog, origin) {
  const base = trimOrigin(origin);
  return {
    manifestVersion: "1.0.0",
    providerId: catalog.providerId ?? PROVIDER_ID,
    name: PROVIDER_NAME + "（静态快照）",
    description: "GitHub Pages / 静态托管可用的降级只读快照：只提供首 50 条，不支持搜索、筛选与分页。",
    homepage: base + "/",
    attribution: {
      name: "dsh-market-hub",
      url: base + "/",
      notice: "静态快照仅含首页条目；完整目录请使用 Cloudflare Worker 或 server/preview.mjs 动态服务。",
    },
    transport: {
      kind: "https-json",
      endpoint: base + "/v1/plugins",
      method: "GET",
    },
    query: {
      supported: [],
      defaultLimit: DEFAULT_LIMIT,
      maxLimit: DEFAULT_LIMIT,
      sorts: [],
    },
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

/** 简单 HTML 说明页（preview / worker 根路由）。 */
export function renderIndexHtml(catalog, origin) {
  const base = trimOrigin(origin);
  const manifestUrl = base + "/catalog-source.json";
  const rows = catalog.items
    .slice(0, 20)
    .map(
      (item) =>
        "<tr><td>" +
        escapeHtml(item.displayName) +
        "</td><td><code>" +
        escapeHtml(item.name) +
        "</code></td><td>" +
        escapeHtml((item.categories ?? []).join(", ")) +
        "</td></tr>",
    )
    .join("");
  return (
    "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\" />" +
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\" />" +
    "<title>DSH Market Hub 标准目录来源</title>" +
    "<style>body{font-family:system-ui,-apple-system,\"Segoe UI\",sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#222}" +
    "code{background:#f2f2f2;padding:.1rem .3rem;border-radius:4px}table{border-collapse:collapse;width:100%}" +
    "td,th{border-bottom:1px solid #ddd;padding:.35rem .5rem;text-align:left;font-size:.9rem}</style></head><body>" +
    "<h1>DSH Market Hub 聚合目录</h1>" +
    "<p>这是一个符合 DSH Community Market 标准来源契约（manifest 1.0.0 / provider page 1.0.0）的只读目录来源。</p>" +
    "<h2>如何添加到 DSH</h2>" +
    "<ol><li>打开 社区插件市场 → 来源 → 添加标准来源；</li>" +
    "<li>粘贴 manifest URL：<code>" +
    escapeHtml(manifestUrl) +
    "</code>。</li></ol>" +
    "<h2>端点</h2><ul>" +
    "<li><a href=\"/catalog-source.json\">/catalog-source.json</a> — 标准来源 manifest</li>" +
    "<li><a href=\"/v1/plugins?limit=5\">/v1/plugins</a> — 标准 provider page（q / category / limit / cursor）</li>" +
    "<li><a href=\"/health\">/health</a> — 健康检查</li>" +
    "<li><a href=\"/catalog.json\">/catalog.json</a> — 完整内部目录（含来源与统计字段）</li></ul>" +
    "<h2>目录概览</h2><p>共 " +
    String(catalog.items.length) +
    " 条，生成于 " +
    escapeHtml(catalog.generatedAt ?? "") +
    "，revision <code>" +
    escapeHtml(catalog.revision ?? "") +
    "</code>。</p>" +
    "<table><thead><tr><th>名称</th><th>包/标识</th><th>分类</th></tr></thead><tbody>" +
    rows +
    "</tbody></table>" +
    "<p>收录不代表安全审核；安装前请自行确认插件来源与代码。</p>" +
    "</body></html>"
  );
}

/** 统一响应头。 */
export const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "public, max-age=60",
  "x-content-type-options": "nosniff",
  "access-control-allow-origin": "*",
};

/**
 * Cloudflare Worker 入口工厂：worker/index.mjs 与单文件 worker.bundle.mjs 共用。
 * 传入已经内联/打包好的 catalog，返回符合 Worker 模块格式的 { fetch } 对象。
 */
export function createWorkerHandler(catalog) {
  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      const method = request.method;
      const configuredOrigin =
        typeof env?.CATALOG_ORIGIN === "string" && env.CATALOG_ORIGIN.length > 0 ? env.CATALOG_ORIGIN : undefined;
      const origin = (configuredOrigin ?? url.origin).replace(/\/+$/u, "");

      const json = (value, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { ...JSON_HEADERS, "access-control-allow-methods": "GET, HEAD, OPTIONS" },
        });

      if (method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET, HEAD, OPTIONS",
            "access-control-allow-headers": "content-type",
          },
        });
      }
      if (method !== "GET" && method !== "HEAD") {
        return json({ error: "method not allowed", code: "method-not-allowed" }, 405);
      }

      let response;
      switch (url.pathname) {
        case "/":
          response = new Response(renderIndexHtml(catalog, origin), {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "public, max-age=60",
              "x-content-type-options": "nosniff",
            },
          });
          break;
        case "/health":
          response = json({
            ok: true,
            items: catalog.items.length,
            generatedAt: catalog.generatedAt,
            revision: catalog.revision,
            providerId: catalog.providerId,
            origin,
          });
          break;
        case "/catalog-source.json":
          response = json(buildManifest(catalog, origin));
          break;
        case "/catalog-source.static.json":
          response = json(buildStaticManifest(catalog, origin));
          break;
        case "/catalog.json":
          response = json(catalog);
          break;
        case "/v1/plugins": {
          const result = handlePlugins(catalog, url.searchParams);
          response = json(result.body, result.status);
          break;
        }
        default:
          response = json({ error: "not found", code: "not-found", path: url.pathname }, 404);
      }
      if (method === "HEAD") {
        return new Response(null, { status: response.status, headers: response.headers });
      }
      return response;
    },
  };
}
