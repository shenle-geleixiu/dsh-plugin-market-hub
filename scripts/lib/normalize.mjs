/**
 * 把四类上游数据归一化为内部候选条目。
 *
 * 内部条目（规范化前）形状：
 * {
 *   sourceId, sources[], name, displayName, summary, description?,
 *   homepage?, latestVersion?, license?, categories[], keywords?,
 *   package?{registry:"npm",name}, repository?{url,subdirectory?},
 *   publisher?{name,url?}, updatedAt?, stats{installs?,stars?,npmWeekly?},
 *   curated?, priority?, featured?
 * }
 *
 * 任何不满足契约身份要求的条目都会抛出 NormalizationSkip，
 * build 会按来源统计丢弃原因。
 */

import {
  normalizeHomepage,
  normalizeIsoDate,
  normalizePackageName,
  normalizeRepository,
  prettifyName,
  sanitizeText,
  uniqueStrings,
} from "./util.mjs";

export class NormalizationSkip extends Error {
  constructor(reason) {
    super(reason);
    this.name = "NormalizationSkip";
    this.reason = reason;
  }
}

/** 契约允许的分类 ID 必须是小写稳定 ID。 */
export const CATEGORY_IDS = [
  "ui",
  "skill",
  "memory",
  "mcp",
  "devtools",
  "integration",
  "theme",
  "productivity",
  "other",
];

export const CATEGORY_LABELS = {
  ui: "界面与交互",
  skill: "技能包",
  memory: "记忆与上下文",
  mcp: "MCP 连接",
  devtools: "开发与运行时",
  integration: "外部集成",
  theme: "主题与外观",
  productivity: "效率与工作流",
  other: "其他",
};

/** DSH 1024Store 的 v2 category -> 我们的稳定分类 ID。 */
const STORE_CATEGORY_MAP = {
  tools: "devtools",
  dev: "devtools",
  ui: "ui",
  skill: "skill",
  session: "productivity",
  model: "integration",
  workflow: "productivity",
  fun: "other",
  notify: "integration",
  theme: "theme",
  memory: "memory",
  mcp: "mcp",
  market: "devtools",
  web: "integration",
  office: "productivity",
  creator: "productivity",
  security: "devtools",
  ai: "integration",
  knowledge: "memory",
  files: "productivity",
  appearance: "theme",
  interface: "ui",
  dev: "devtools",
  runtime: "devtools",
  desktop: "ui",
  connect: "integration",
  finance: "integration",
  life: "other",
  client: "ui",
  productivity: "productivity",
  integration: "integration",
  other: "other",
};

/** 把分类 ID 列表映射为稳定 ID；未知值归入 other。 */
export function mapCategories(values) {
  if (!Array.isArray(values)) return ["other"];
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const key = value.trim().toLowerCase();
    const mapped = STORE_CATEGORY_MAP[key];
    if (mapped !== undefined && !result.includes(mapped)) result.push(mapped);
  }
  if (result.length === 0) result.push("other");
  return result;
}

/** 从 npm 关键词/描述推断分类（可多选）。 */
export function inferCategories(name, keywords, summary) {
  const haystack = [name, ...(Array.isArray(keywords) ? keywords : []), summary ?? ""]
    .join(" ")
    .toLowerCase();
  const result = [];
  const push = (value) => {
    if (!result.includes(value)) result.push(value);
  };
  if (/(?:^|[^a-z])mcp(?:[^a-z]|$)/u.test(haystack)) push("mcp");
  if (/memory|记忆|上下文|context|recall/u.test(haystack)) push("memory");
  if (/skill|技能|agent-skill/u.test(haystack)) push("skill");
  if (/theme|skin|主题|外观|wallpaper/u.test(haystack)) push("theme");
  if (/\b(?:ui|sidebar|panel|widget|pet|动画|界面|侧边栏|挂件|renderer|component)\b/u.test(haystack)) push("ui");
  if (/\b(?:notify|notification|webhook|onebot|qq|wechat|telegram|slack|email|im\b|integration|bridge|hook)\b/u.test(haystack)) push("integration");
  if (/\b(?:workflow|schedule|automation|productivity|agent-team|task|todo|plan|goal|效率|工作流)\b/u.test(haystack)) push("productivity");
  if (/\b(?:devtools|developer|cli|terminal|shell|sandbox|runtime|debug|context-?engineer|tool|工具|调试|开发)\b/u.test(haystack)) push("devtools");
  return result.length > 0 ? result.slice(0, 6) : ["other"];
}

/** 从 install 命令里提取身份（只取身份，丢弃命令文本）。 */
export function parseInstallTarget(command) {
  if (typeof command !== "string") return { kind: "none" };
  const match = /^dsh\s+plugin\b[^\r\n]*?\badd\s+(\S+)\s*$/u.exec(command.trim());
  if (!match) return { kind: "none" };
  const target = match[1];
  const githubMatch = /^github:([^#\s]+)(?:#path:(.+))?$/u.exec(target);
  if (githubMatch) {
    const parts = githubMatch[1].split("/").filter(Boolean);
    if (parts.length < 2) return { kind: "none" };
    return {
      kind: "github",
      ownerRepo: parts[0] + "/" + parts[1],
      subdirectory: githubMatch[2] === undefined ? null : sanitizeText(githubMatch[2], 240),
    };
  }
  const packageName = normalizePackageName(target);
  if (packageName !== null) return { kind: "npm", packageName };
  return { kind: "none" };
}

function validSubdirectory(value) {
  if (typeof value !== "string") return undefined;
  const normalized = normalizeRepository({ url: "https://github.com/example/example", subdirectory: value });
  return normalized?.subdirectory;
}

/** 1024Store 的 id 形如 owner/repo/path/to/subdir。 */
function subdirectoryFromId(id) {
  if (typeof id !== "string") return undefined;
  const segments = id.split("/").filter(Boolean);
  if (segments.length <= 2) return undefined;
  return validSubdirectory(segments.slice(2).join("/"));
}

function githubProfileUrl(owner) {
  if (typeof owner !== "string" || !/^[A-Za-z0-9._-]+$/u.test(owner)) return undefined;
  return "https://github.com/" + owner;
}

function makePublisher(name, url) {
  const sanitized = sanitizeText(name, 120);
  if (sanitized.length === 0) return undefined;
  const publisher = { name: sanitized };
  const normalizedUrl = normalizeHomepage(url);
  if (normalizedUrl !== null) publisher.url = normalizedUrl;
  return publisher;
}

function firstSummary(candidates, fallback) {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) return candidate;
  }
  return fallback;
}

/** 1024Store v2：https://deepseek1024.com/api/v2/plugins */
export function normalize1024store(raw, source) {
  if (!raw || typeof raw !== "object") throw new NormalizationSkip("条目不是对象");
  const install = parseInstallTarget(raw.install);
  let packageName = install.kind === "npm" ? install.packageName : null;
  let repository = normalizeRepository(raw.url);
  const idSubdirectory = subdirectoryFromId(raw.id);
  if (repository !== null && idSubdirectory !== undefined) {
    repository = { url: repository.url, subdirectory: idSubdirectory };
  }
  if (install.kind === "github") {
    const githubRepository = normalizeRepository("https://github.com/" + install.ownerRepo);
    if (githubRepository !== null) {
      repository =
        install.subdirectory !== null && install.subdirectory !== undefined
          ? { url: githubRepository.url, subdirectory: install.subdirectory }
          : githubRepository;
    }
  }
  if (packageName === null && repository === null) {
    throw new NormalizationSkip("缺少 npm package 与 repository 身份");
  }
  const displaySource = firstSummary(
    [typeof raw.name === "string" ? raw.name : undefined, raw.id, packageName ?? undefined],
    "",
  );
  const displayName = sanitizeText(prettifyName(displaySource), 120);
  if (displayName.length === 0) throw new NormalizationSkip("缺少 displayName");
  const summary = sanitizeText(
    firstSummary(
      [raw.description?.en, raw.description?.zh, typeof raw.description === "string" ? raw.description : undefined],
      displayName + "：来自 DSH 1024Store 的插件。",
    ),
    1000,
  );
  const english = sanitizeText(raw.description?.en, 5000);
  const chinese = sanitizeText(raw.description?.zh, 5000);
  const description =
    english.length === 0 && chinese.length === 0
      ? undefined
      : sanitizeText(
          english.length > 0 && chinese.length > 0 && english !== chinese ? english + " ｜ " + chinese : english.length > 0 ? english : chinese,
          5000,
        );
  const name = sanitizeText(
    firstSummary([typeof raw.name === "string" ? raw.name : undefined, packageName ?? undefined], displayName),
    160,
  );
  const item = {
    sourceId: source.id,
    sources: [source.id],
    name,
    displayName,
    summary,
    categories: mapCategories([raw.category]),
    package: packageName === null ? undefined : { registry: "npm", name: packageName },
    repository: repository === undefined ? undefined : repository,
    publisher: makePublisher(raw.owner, githubProfileUrl(raw.owner)),
    stats: {
      installs: Number.isFinite(raw.installCount) ? raw.installCount : undefined,
      stars: Number.isFinite(raw.stars) ? raw.stars : undefined,
      npmWeekly: Number.isFinite(raw.npmDownloads7d) ? raw.npmDownloads7d : undefined,
    },
  };
  if (description !== undefined) item.description = description;
  item.updatedAt = normalizeIsoDate(raw.updatedAt) ?? undefined;
  if (item.updatedAt === undefined) delete item.updatedAt;
  if (item.repository === undefined) delete item.repository;
  if (item.package === undefined) delete item.package;
  if (item.publisher === undefined) delete item.publisher;
  return item;
}

/** dshfind 标准来源页：已经接近标准 item 结构。 */
export function normalizeDshfind(raw, source) {
  if (!raw || typeof raw !== "object") throw new NormalizationSkip("条目不是对象");
  const packageName = raw.package && typeof raw.package === "object" ? normalizePackageName(raw.package.name) : null;
  const repository = raw.repository === undefined ? null : normalizeRepository(raw.repository);
  if (packageName === null && repository === null) {
    throw new NormalizationSkip("缺少 npm package 与 repository 身份");
  }
  const name = sanitizeText(raw.name, 160);
  const displayName = sanitizeText(raw.displayName, 120);
  const summary = sanitizeText(raw.summary, 1000);
  if (name.length === 0 || displayName.length === 0 || summary.length === 0) {
    throw new NormalizationSkip("缺少 name/displayName/summary");
  }
  const item = {
    sourceId: source.id,
    sources: [source.id],
    name,
    displayName,
    summary,
    categories: mapCategories(raw.categories),
    publisher: makePublisher(raw.publisher?.name, raw.publisher?.url),
    stats: {},
  };
  if (packageName !== null) item.package = { registry: "npm", name: packageName };
  if (repository !== null) item.repository = repository;
  const description = sanitizeText(raw.description, 5000);
  if (description.length > 0) item.description = description;
  const homepage = normalizeHomepage(raw.homepage);
  if (homepage !== null) item.homepage = homepage;
  const latestVersion = sanitizeText(raw.latestVersion, 64);
  if (latestVersion.length > 0) item.latestVersion = latestVersion;
  const license = sanitizeText(raw.license, 80);
  if (license.length > 0) item.license = license;
  const keywords = uniqueStrings(raw.keywords, { maxLength: 64, maxCount: 32 });
  if (keywords.length > 0) item.keywords = keywords;
  const updatedAt = normalizeIsoDate(raw.updatedAt);
  if (updatedAt !== null) item.updatedAt = updatedAt;
  if (item.publisher === undefined) delete item.publisher;
  return item;
}

/** npm registry search：https://registry.npmjs.org/-/v1/search */
export function normalizeNpmSearch(object, source, queryConfig) {
  if (!object || typeof object !== "object") throw new NormalizationSkip("条目不是对象");
  const pkg = object.package ?? {};
  const packageName = normalizePackageName(pkg.name);
  if (packageName === null) throw new NormalizationSkip("npm 包名不合法");
  const description = sanitizeText(pkg.description, 1000);
  const keywords = uniqueStrings(pkg.keywords, { maxLength: 64, maxCount: 32 });
  const relevanceText = (packageName + " " + description + " " + keywords.join(" ")).toLowerCase();
  if (queryConfig.requireDshMention === true && !/(?:dsh|deepseek|harness)/u.test(relevanceText)) {
    throw new NormalizationSkip("与 DSH 无关（query 要求提及 dsh/deepseek/harness）");
  }
  const displayName = sanitizeText(prettifyName(packageName), 120);
  if (displayName.length === 0) throw new NormalizationSkip("缺少 displayName");
  const summary = description.length > 0 ? description : displayName + "：来自 npm 的 DSH 插件包。";
  const repository = normalizeRepository(pkg.links?.repository);
  const publisherUsername = typeof pkg.publisher?.username === "string" ? pkg.publisher.username : undefined;
  const fallbackMaintainer = Array.isArray(pkg.maintainers) && typeof pkg.maintainers[0]?.username === "string" ? pkg.maintainers[0].username : undefined;
  const publisherName = publisherUsername !== undefined && publisherUsername.toLowerCase() !== "github actions" ? publisherUsername : fallbackMaintainer;
  const item = {
    sourceId: source.id,
    sources: [source.id],
    name: packageName,
    displayName,
    summary,
    description: description.length >= summary.length ? undefined : undefined,
    categories: inferCategories(packageName, keywords, description),
    package: { registry: "npm", name: packageName },
    publisher: makePublisher(publisherName, publisherName === undefined ? undefined : "https://github.com/" + publisherName),
    stats: {
      npmWeekly: Number.isFinite(object.downloads?.weekly) ? object.downloads.weekly : undefined,
    },
  };
  delete item.description;
  if (description.length > summary.length) item.description = sanitizeText(description, 5000);
  if (repository !== null) item.repository = repository;
  const homepage = normalizeHomepage(pkg.links?.homepage);
  if (homepage !== null) item.homepage = homepage;
  const latestVersion = sanitizeText(pkg.version, 64);
  if (latestVersion.length > 0) item.latestVersion = latestVersion;
  const license = sanitizeText(typeof pkg.license === "string" ? pkg.license : pkg.license?.type, 80);
  if (license.length > 0) item.license = license;
  if (keywords.length > 0) item.keywords = keywords;
  const updatedAt = normalizeIsoDate(pkg.date);
  if (updatedAt !== null) item.updatedAt = updatedAt;
  if (item.publisher === undefined) delete item.publisher;
  if (queryConfig.official === true) item.official = true;
  return item;
}

function curatedPackage(entry) {
  const candidate =
    entry.package !== undefined
      ? entry.package
      : entry.npm !== undefined
        ? entry.npm
        : entry.npmPackage !== undefined
          ? entry.npmPackage
          : entry.packageName !== undefined
            ? entry.packageName
            : undefined;
  if (candidate === null || candidate === undefined) return null;
  if (typeof candidate === "string") {
    const name = normalizePackageName(candidate);
    return name === null ? null : { registry: "npm", name };
  }
  if (typeof candidate === "object") {
    const name = normalizePackageName(candidate.name);
    return name === null ? null : { registry: "npm", name };
  }
  return null;
}

function curatedRepository(entry) {
  const candidate =
    entry.repository !== undefined ? entry.repository : entry.repo !== undefined ? entry.repo : entry.repositoryUrl;
  if (candidate === undefined) return null;
  return normalizeRepository(candidate);
}

/**
 * data/curated.json 与 research/curated-plugins.json 的宽松归一化：
 * 允许 package/repository 用字符串或对象表达，其余字段缺失时自动推断。
 */
export function normalizeCurated(entry, source) {
  if (!entry || typeof entry !== "object") throw new NormalizationSkip("精选条目不是对象");
  const pkg = curatedPackage(entry);
  const repository = curatedRepository(entry);
  if (pkg === null && repository === null) throw new NormalizationSkip("精选条目缺少 package 与 repository 身份");
  const fallbackName =
    (pkg !== null ? pkg.name : undefined) ??
    (repository !== null ? repository.url.replace(/^https:\/\/[^/]+\//u, "") : undefined) ??
    (typeof entry.name === "string" ? entry.name : "");
  const displayName = sanitizeText(
    typeof entry.displayName === "string" && entry.displayName.length > 0 ? entry.displayName : prettifyName(fallbackName),
    120,
  );
  if (displayName.length === 0) throw new NormalizationSkip("精选条目缺少 displayName");
  const summary = sanitizeText(
    firstSummary([entry.summary, entry.descriptionZh, entry.title, entry.description], displayName + "：精选 DSH 插件。"),
    1000,
  );
  const description = sanitizeText(typeof entry.description === "string" ? entry.description : "", 5000);
  const keywords = uniqueStrings(entry.keywords, { maxLength: 64, maxCount: 32 });
  const rawCategories = typeof entry.categories === "string" ? [entry.categories] : entry.categories;
  const categories =
    Array.isArray(rawCategories) && rawCategories.length > 0
      ? (() => {
          const mapped = [];
          for (const value of rawCategories) {
            if (typeof value !== "string") continue;
            const key = value.trim().toLowerCase();
            const category = CATEGORY_IDS.includes(key) ? key : STORE_CATEGORY_MAP[key];
            if (category !== undefined && !mapped.includes(category)) mapped.push(category);
          }
          const specific = mapped.filter((value) => value !== "other");
          const usable = specific.length > 0 ? specific : mapped;
          return usable.length > 0 ? usable : inferCategories(fallbackName, keywords, summary);
        })()
      : inferCategories(fallbackName, keywords, summary);
  const item = {
    sourceId: source.id,
    sources: [source.id],
    name: sanitizeText(typeof entry.name === "string" && entry.name.length > 0 ? entry.name : fallbackName, 160),
    displayName,
    summary,
    categories,
    curated: true,
    priority: Number.isFinite(entry.priority) ? entry.priority : 70,
    featured: entry.featured === true,
    stats: {},
  };
  if (pkg !== null) item.package = pkg;
  if (repository !== null) item.repository = repository;
  if (description.length > 0) item.description = description;
  const homepage = normalizeHomepage(entry.homepage);
  if (homepage !== null) item.homepage = homepage;
  const latestVersion = sanitizeText(entry.latestVersion, 64);
  if (latestVersion.length > 0) item.latestVersion = latestVersion;
  const license = sanitizeText(entry.license, 80);
  if (license.length > 0) item.license = license;
  if (keywords.length > 0) item.keywords = keywords;
  let publisher = makePublisher(entry.publisher?.name ?? entry.publisher, entry.publisher?.url);
  if (publisher === undefined && repository !== null) {
    try {
      const repositoryUrl = new URL(repository.url);
      if (repositoryUrl.hostname === "github.com") {
        const owner = repositoryUrl.pathname.split("/").filter(Boolean)[0];
        if (owner !== undefined) publisher = makePublisher(owner, "https://github.com/" + owner);
      }
    } catch {
      publisher = undefined;
    }
  }
  if (publisher !== undefined) item.publisher = publisher;
  const updatedAt = normalizeIsoDate(entry.updatedAt);
  if (updatedAt !== null) item.updatedAt = updatedAt;
  return item;
}

/**
 * format-1 插件索引（dsh.so market index / dsh-plugin-catalog index）：
 * 顶层 { format, title, description, metadata, plugins[] }，条目带
 * name / title / description{en,zh} / repository{url,subdirectory?} /
 * metadata{category,keywords,labels,sortKeys} / versions[{version,publishTimestamp,source:{type,url,commit}}]。
 *
 * 分类的 label 与 category 都是 provider 自有词表，这里只映射到稳定 ID；
 * 身份优先取 npm（versions[].source.type === "npm" 或配置 packageFromNpmVersion），
 * 否则退化为 repository。
 */
export function normalizeFormat1Index(raw, source) {
  if (!raw || typeof raw !== "object") throw new NormalizationSkip("条目不是对象");
  const metadata = raw.metadata ?? {};
  const labels = Array.isArray(metadata.labels) ? metadata.labels : [];
  for (const label of source.requireLabels ?? []) {
    if (!labels.includes(label)) throw new NormalizationSkip("缺少必需标签 " + label);
  }
  for (const label of source.excludeLabels ?? []) {
    if (labels.includes(label)) throw new NormalizationSkip("带有排除标签 " + label);
  }
  const versions = Array.isArray(raw.versions) ? raw.versions : [];
  const primaryVersion = versions[0];
  const sourceType = primaryVersion?.source?.type;
  const packageCandidate = normalizePackageName(raw.name);
  const packageAllowed =
    packageCandidate !== null &&
    (source.packageFromNpmVersion === true ? sourceType !== "git" : sourceType === "npm" || source.packageFromRawName === true);
  const repository = raw.repository === undefined ? null : normalizeRepository(raw.repository);
  if (!packageAllowed && repository === null) throw new NormalizationSkip("既没有 npm package 也没有 repository 身份");
  const rawTitle = typeof raw.title === "string" ? raw.title : raw.title?.en !== undefined ? String(raw.title.en) : undefined;
  const displayName = sanitizeText(
    rawTitle !== undefined && rawTitle.length > 0 ? rawTitle : prettifyName(raw.name ?? ""),
    120,
  );
  if (displayName.length === 0) throw new NormalizationSkip("缺少 displayName");
  const english = sanitizeText(raw.description?.en ?? (typeof raw.description === "string" ? raw.description : ""), 1000);
  const chinese = sanitizeText(raw.description?.zh, 1000);
  const summary = english.length > 0 ? english : chinese.length > 0 ? chinese : displayName + "：来自 " + (source.name ?? source.id) + " 的 DSH 插件。";
  const descriptionParts = [sanitizeText(raw.description?.en, 4000), sanitizeText(raw.description?.zh, 4000)].filter(
    (value) => value.length > 0,
  );
  const description = descriptionParts.length > 0 ? sanitizeText(Array.from(new Set(descriptionParts)).join(" ｜ "), 5000) : undefined;
  const categoryValues = [];
  if (typeof metadata.category === "string") categoryValues.push(metadata.category);
  if (raw.category !== undefined) categoryValues.push(raw.category);
  const mappedCategories = categoryValues.length > 0 ? mapCategories(categoryValues) : [];
  const inferred = inferCategories(raw.name ?? displayName, metadata.keywords, summary);
  const specific = mappedCategories.filter((value) => value !== "other");
  const categories = specific.length > 0 ? specific : inferred;
  const item = {
    sourceId: source.id,
    sources: [source.id],
    name: sanitizeText(packageAllowed ? packageCandidate : (raw.name ?? displayName), 160),
    displayName,
    summary,
    categories,
    stats: {},
  };
  if (packageAllowed) item.package = { registry: "npm", name: packageCandidate };
  if (repository !== null) item.repository = repository;
  if (description !== undefined && description.length > summary.length) item.description = description;
  const homepage = normalizeHomepage(raw.homepage);
  if (homepage !== null) item.homepage = homepage;
  const version = sanitizeText(primaryVersion?.version, 64);
  if (version.length > 0) item.latestVersion = version;
  const keywords = uniqueStrings(metadata.keywords, { maxLength: 64, maxCount: 32 });
  if (keywords.length > 0) item.keywords = keywords;
  const publisher = makePublisher(
    raw.author ?? (repository !== null ? new URL(repository.url).pathname.split("/").filter(Boolean)[0] : undefined),
    repository !== null && new URL(repository.url).hostname === "github.com"
      ? "https://github.com/" + new URL(repository.url).pathname.split("/").filter(Boolean)[0]
      : undefined,
  );
  if (publisher !== undefined) item.publisher = publisher;
  const stars = Number(metadata.sortKeys?.stars);
  if (Number.isFinite(stars)) item.stats.stars = stars;
  const publishTimestamp = Number(primaryVersion?.publishTimestamp);
  if (Number.isFinite(publishTimestamp) && publishTimestamp > 0) {
    const updatedAt = normalizeIsoDate(new Date(publishTimestamp * 1000).toISOString());
    if (updatedAt !== null) item.updatedAt = updatedAt;
  }
  return item;
}

export { githubProfileUrl };