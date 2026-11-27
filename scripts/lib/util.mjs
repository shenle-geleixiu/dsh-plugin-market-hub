/**
 * 通用工具：文本清洗、身份校验、时间与 URL 归一化。
 * 所有函数都是纯函数，方便被 build / validate / test 复用。
 */

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const CONTROL_AND_BIDI = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/gu;
const EXTRA_INVISIBLE = /[\u200B-\u200F\u2028\u2029\u2060-\u2064\uFEFF]/gu;

/**
 * 把任意远程字符串清洗成 manifest/page schema 允许的纯文本：
 * 去掉控制字符与双向文本控制符，折叠空白，截断到 maxLength。
 */
export function sanitizeText(value, maxLength) {
  if (typeof value !== "string") return "";
  let text = value.replace(CONTROL_AND_BIDI, " ").replace(EXTRA_INVISIBLE, "");
  text = text.replace(/\s+/gu, " ").trim();
  if (maxLength !== undefined && text.length > maxLength) {
    text = text.slice(0, maxLength).trim();
  }
  return text;
}

export function hasControlChars(value) {
  return typeof value === "string" && (CONTROL_AND_BIDI.test(value) || EXTRA_INVISIBLE.test(value));
}

/** 把名字整理成给人看的 displayName：去掉 @scope/ 与 dsh- 前缀，词首大写。 */
export function prettifyName(rawName) {
  if (typeof rawName !== "string") return "";
  let name = rawName.trim();
  if (name.startsWith("@")) {
    const slash = name.indexOf("/");
    if (slash !== -1) name = name.slice(slash + 1);
  }
  name = name.replace(/^dsh[-_.]?/iu, "");
  name = name.replace(/[-_.]+/gu, " ").trim();
  if (name.length === 0) name = rawName.trim();
  return name
    .split(" ")
    .filter(Boolean)
    .map((word) => (word.length <= 3 && word === word.toLowerCase() ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ")
    .slice(0, 120);
}

const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;

export function normalizePackageName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (name.length === 0 || name.length > 214) return null;
  if (!PACKAGE_NAME_PATTERN.test(name)) return null;
  return name;
}

export function isHttpsUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

function stripGitPrefix(value) {
  let text = value.trim();
  text = text.replace(/^git\+/iu, "");
  if (text.startsWith("github:")) text = "https://github.com/" + text.slice("github:".length);
  const sshMatch = /^git@github\.com:([^/]+)\/(.+)$/u.exec(text);
  if (sshMatch) text = "https://github.com/" + sshMatch[1] + "/" + sshMatch[2];
  const sshUrlMatch = /^ssh:\/\/git@github\.com\/([^/]+)\/(.+)$/u.exec(text);
  if (sshUrlMatch) text = "https://github.com/" + sshUrlMatch[1] + "/" + sshUrlMatch[2];
  return text;
}

function normalizeSubdirectory(value) {
  if (typeof value !== "string") return undefined;
  let sub = value.trim();
  if (sub.length === 0 || sub.length > 240) return undefined;
  sub = sub.replace(/^\/+/u, "").replace(/\/+$/u, "");
  if (sub.length === 0 || sub.includes("\\")) return undefined;
  const segments = sub.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) return undefined;
  return sub;
}

/**
 * 把各种来源里的 repository 声明归一化为契约允许的 { url, subdirectory? }。
 * 只接受无凭据 https、无 query/fragment、无自定义端口的地址；
 * github.com 地址必须是恰好 owner/repo 两段。
 */
export function normalizeRepository(value) {
  if (value === null || value === undefined) return null;
  let rawUrl;
  let rawSubdirectory;
  if (typeof value === "string") {
    rawUrl = value;
  } else if (typeof value === "object") {
    rawUrl = typeof value.url === "string" ? value.url : "";
    rawSubdirectory = value.directory !== undefined ? value.directory : value.subdirectory;
  } else {
    return null;
  }
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) return null;
  let text = stripGitPrefix(rawUrl);
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u.test(text)) text = "https://github.com/" + text;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (url.port !== "" && url.port !== "443") return null;
  if (url.search !== "" || url.hash !== "") return null;
  let pathname = url.pathname.replace(/\/+$/u, "");
  pathname = pathname.replace(/\.git$/iu, "");
  if (pathname.length === 0) return null;
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const hostname = url.hostname.toLowerCase();
  if (hostname === "github.com") {
    if (segments.length !== 2) return null;
    const owner = segments[0].toLowerCase();
    const repo = segments[1].toLowerCase();
    if (!/^[a-z0-9._-]+$/u.test(owner) || !/^[a-z0-9._-]+$/u.test(repo)) return null;
    url.pathname = "/" + owner + "/" + repo;
  } else {
    if (segments.some((segment) => segment === "." || segment === "..")) return null;
    url.pathname = pathname;
  }
  url.hostname = hostname;
  url.protocol = "https:";
  const normalized = { url: url.toString().replace(/\/$/u, "") };
  const subdirectory = normalizeSubdirectory(rawSubdirectory);
  if (subdirectory !== undefined) normalized.subdirectory = subdirectory;
  return normalized;
}

/** 归一化 https homepage：去掉 fragment 与 query 之后的绝对 https 地址。 */
export function normalizeHomepage(value) {
  if (typeof value !== "string") return null;
  let text = stripGitPrefix(value.trim());
  if (text.length === 0) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (url.port !== "" && url.port !== "443") return null;
  url.hash = "";
  const href = url.toString();
  if (href.length > 2048) return null;
  return href;
}

/** 把各种时间表示归一化为 RFC 3339（date-time）字符串。 */
export function normalizeIsoDate(value) {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(typeof value === "string" ? value : Number(value));
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 2000 || year > 2100) return null;
  return date.toISOString();
}

/** 去重并清洗字符串数组。 */
export function uniqueStrings(values, options = {}) {
  const maxEach = options.maxLength ?? 64;
  const maxCount = options.maxCount ?? 32;
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const text = sanitizeText(value, maxEach);
    if (text.length === 0) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
    if (result.length >= maxCount) break;
  }
  return result;
}

/** 限制日期间隔，用于报告里的相对时间。 */
export function daysSince(value, now = Date.now()) {
  if (typeof value !== "string") return Number.POSITIVE_INFINITY;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return Number.POSITIVE_INFINITY;
  return Math.max(0, (now - time) / 86_400_000);
}
