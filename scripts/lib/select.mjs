/**
 * 去重、打分的合并与挑选逻辑。
 *
 * 去重规则（与 README 一致）：
 *   1. 有 npm package 的条目按 package name 归组；
 *   2. 没有 package 的条目按 repository 身份（https://github.com/owner/repo[#subdir]）归组；
 *   3. 一个条目同时声明 package 与 repository 时把两个 key 并到同一组，
 *      因此"1024Store 用 install 命令指向 npm 包"和"npm 搜索里的同一个包"会合并。
 *
 * 挑选规则：精选条目固定保留，其余按来源配额轮转挑选，配额用尽后按全局分数补齐。
 */

import { CATEGORY_IDS } from "./normalize.mjs";
import { daysSince, sanitizeText } from "./util.mjs";

function fnv1a(value) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function repoKey(repository) {
  return (
    "repo:" +
    repository.url +
    (repository.subdirectory === undefined ? "" : "#" + repository.subdirectory)
  );
}

/**
 * 计算条目的去重身份 key。
 *
 * 规则：
 *   - 有 npm package：主 key 为 package 名；如果它同时声明了不带 subdirectory 的
 *     repository，且该 repository 在候选集中只对应一个 package，则额外加入
 *     repository key，用来吸收"只有仓库、没有包名"的重复条目（例如 1024Store
 *     用 github: 形式安装的条目）。
 *   - 没有 package：只能按 repository（含 subdirectory）身份归组。
 *
 * 注意：同一个 monorepo 会挂多个包，所以绝不能让所有包都按 repository 根归组，
 * 否则整个官方 deepseek-harness 仓库会被并成一条。
 */
export function identityKeys(item, repoRootPackages) {
  const keys = [];
  if (item.package !== undefined) {
    keys.push("pkg:" + item.package.name);
    if (
      item.repository !== undefined &&
      item.repository.subdirectory === undefined &&
      repoRootPackages !== undefined &&
      (repoRootPackages.get(item.repository.url)?.size ?? 0) <= 1
    ) {
      keys.push(repoKey(item.repository));
    }
    return keys;
  }
  if (item.repository !== undefined) keys.push(repoKey(item.repository));
  return keys;
}

export function computeRepoRootPackages(candidates) {
  const map = new Map();
  for (const item of candidates) {
    if (item.package === undefined || item.repository === undefined) continue;
    if (item.repository.subdirectory !== undefined) continue;
    if (!map.has(item.repository.url)) map.set(item.repository.url, new Set());
    map.get(item.repository.url).add(item.package.name);
  }
  return map;
}

function chooseBase(members) {
  const ranked = members
    .map((member, index) => ({ member, index }))
    .sort((left, right) => {
      const leftCurated = left.member.curated === true ? 1 : 0;
      const rightCurated = right.member.curated === true ? 1 : 0;
      if (leftCurated !== rightCurated) return rightCurated - leftCurated;
      if (leftCurated === 1) {
        const priority = (right.member.priority ?? 0) - (left.member.priority ?? 0);
        if (priority !== 0) return priority;
      }
      const leftPackage = left.member.package !== undefined ? 1 : 0;
      const rightPackage = right.member.package !== undefined ? 1 : 0;
      if (leftPackage !== rightPackage) return rightPackage - leftPackage;
      const sourceDelta = right.member.sources.length - left.member.sources.length;
      if (sourceDelta !== 0) return sourceDelta;
      return left.index - right.index;
    });
  return ranked[0].member;
}

function pickFirst(values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function maxNumber(values) {
  let result;
  for (const value of values) {
    if (Number.isFinite(value) && (result === undefined || value > result)) result = value;
  }
  return result;
}

function maxIso(values) {
  let best;
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (best === undefined || Date.parse(value) > Date.parse(best)) best = value;
  }
  return best;
}

function unionArrays(members, field, maxCount) {
  const result = [];
  for (const member of members) {
    const values = member[field];
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      if (typeof value !== "string" || value.length === 0) continue;
      if (result.includes(value)) continue;
      result.push(value);
      if (result.length >= maxCount) return result;
    }
  }
  return result;
}

/** 把同一个身份组的多条候选合并成一条目录条目。 */
export function mergeGroup(members) {
  const base = chooseBase(members);
  const pkg = pickFirst(members.map((member) => member.package));
  const repository = pickFirst([base.repository, ...members.map((member) => member.repository)]);
  const summary = sanitizeText(
    pickFirst([
      base.curated === true ? base.summary : undefined,
      ...members.map((member) => member.summary).sort((left, right) => right.length - left.length),
    ]),
    1000,
  );
  const descriptionCandidates = members.map((member) => member.description).filter((value) => typeof value === "string");
  const description = descriptionCandidates.sort((left, right) => right.length - left.length)[0];
  const mergedCategories = unionArrays([base, ...members], "categories", 32).filter((value) => CATEGORY_IDS.includes(value));
  // 多来源分类取并集；只要还有更具体的分类，就不要保留兜底分类 other，避免噪音。
  const specificCategories = mergedCategories.filter((value) => value !== "other");
  const categories = specificCategories.length > 0 ? specificCategories : mergedCategories;
  const keywords = unionArrays(members, "keywords", 32);
  const sources = unionArrays(members, "sources", 8);
  const curated = members.some((member) => member.curated === true);
  const priority = maxNumber(members.map((member) => member.priority)) ?? 0;
  const merged = {
    name: sanitizeText(pickFirst([base.name, ...members.map((member) => member.name)]), 160),
    displayName: sanitizeText(pickFirst([base.displayName, ...members.map((member) => member.displayName)]), 120),
    summary,
    categories: categories.length > 0 ? categories : ["other"],
    sources,
    curated,
    priority,
    stats: {
      installs: maxNumber(members.map((member) => member.stats?.installs)),
      stars: maxNumber(members.map((member) => member.stats?.stars)),
      npmWeekly: maxNumber(members.map((member) => member.stats?.npmWeekly)),
    },
    official: members.some((member) => member.official === true),
    featured: members.some((member) => member.featured === true),
  };
  if (pkg !== undefined) merged.package = pkg;
  if (repository !== undefined) merged.repository = repository;
  if (description !== undefined && description.length > summary.length) merged.description = sanitizeText(description, 5000);
  const homepage = pickFirst([base.homepage, ...members.map((member) => member.homepage)]);
  if (homepage !== undefined) merged.homepage = homepage;
  const latestVersion = pickFirst([base.latestVersion, ...members.map((member) => member.latestVersion)]);
  if (latestVersion !== undefined) merged.latestVersion = sanitizeText(latestVersion, 64);
  const license = pickFirst([base.license, ...members.map((member) => member.license)]);
  if (license !== undefined) merged.license = sanitizeText(license, 80);
  const publisher = pickFirst([base.publisher, ...members.map((member) => member.publisher)]);
  if (publisher !== undefined) merged.publisher = publisher;
  const keywordsFiltered = keywords.filter((value) => value.length <= 64);
  if (keywordsFiltered.length > 0) merged.keywords = keywordsFiltered;
  const updatedAt = maxIso(members.map((member) => member.updatedAt));
  if (updatedAt !== undefined) merged.updatedAt = updatedAt;
  merged.sourceSet = sources;
  merged.identityKey =
    pkg !== undefined
      ? "pkg:" + pkg.name
      : repository !== undefined
        ? repoKey(repository)
        : "unknown:" + (merged.displayName || merged.name);
  return merged;
}

/** 用于 Host 可见 page 的稳定 id。 */
export function itemId(item) {
  if (item.package !== undefined) {
    const id = "npm:" + item.package.name;
    return id.length <= 160 ? id : "npm:" + item.package.name.slice(0, 120) + ":" + fnv1a(id);
  }
  const identity = item.repository.url.replace(/^https:\/\//u, "").replace(/\/+$/u, "");
  let id = "repo:" + identity;
  if (item.repository.subdirectory !== undefined) id += ":" + item.repository.subdirectory;
  return id.length <= 160 ? id : "repo:" + identity.slice(0, 120) + ":" + fnv1a(id);
}

/** 条目质量分：可安装性优先，其次安装量/star/下载量与新鲜度。 */
export function scoreItem(item, now = Date.now()) {
  let score = 0;
  if (item.package !== undefined) score += 26;
  if (item.repository !== undefined) score += 4;
  score += 12 * Math.max(0, item.sources.length - 1);
  score += 10 * Math.log10(1 + (item.stats.installs ?? 0));
  score += 5 * Math.log10(1 + (item.stats.stars ?? 0));
  score += 8 * Math.log10(1 + (item.stats.npmWeekly ?? 0));
  const age = daysSince(item.updatedAt, now);
  if (age <= 7) score += 8;
  else if (age <= 30) score += 5;
  else if (age <= 90) score += 2;
  if (item.summary.length >= 24) score += 3;
  else if (item.summary.length >= 8) score += 1;
  if (item.categories.length === 1 && item.categories[0] === "other") score -= 3;
  if (item.official) score += 2;
  if (item.curated) score += 1000 + (item.priority ?? 0);
  if (item.featured) score += 50;
  return score;
}

function compareByScore(left, right) {
  if (right.score !== left.score) return right.score - left.score;
  return left.item.displayName.localeCompare(right.item.displayName, "zh");
}

export function groupAndMerge(candidates) {
  const parent = new Map();
  function find(key) {
    let current = key;
    while (parent.get(current) !== current) current = parent.get(current);
    let node = key;
    while (parent.get(node) !== current) {
      const next = parent.get(node);
      parent.set(node, current);
      node = next;
    }
    return current;
  }
  function union(left, right) {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot === rightRoot) return;
    parent.set(rightRoot, leftRoot);
  }
  const repoRootPackages = computeRepoRootPackages(candidates);
  const keysByItem = candidates.map((item) => {
    const keys = identityKeys(item, repoRootPackages);
    for (const key of keys) if (!parent.has(key)) parent.set(key, key);
    for (let index = 1; index < keys.length; index += 1) union(keys[0], keys[index]);
    return keys;
  });
  candidates.forEach((item, index) => {
    if (keysByItem[index].length === 0) {
      const key = "item:" + index;
      parent.set(key, key);
      keysByItem[index] = [key];
    }
  });
  const groups = new Map();
  for (const key of parent.keys()) {
    const root = find(key);
    if (!groups.has(root)) groups.set(root, []);
  }
  candidates.forEach((item, index) => {
    const root = find(keysByItem[index][0]);
    groups.get(root).push(item);
  });
  return Array.from(groups.values()).map((members) => mergeGroup(members));
}

/**
 * 按来源配额挑选条目。
 * @returns {{items: object[], selection: object}}
 */
export function selectCatalog(merged, options) {
  const target = Math.max(options.minItems, Math.min(options.maxItems, options.targetItems));
  const now = options.now ?? Date.now();
  const scored = merged.map((item) => ({ item, score: scoreItem(item, now) }));
  const pinned = scored.filter((entry) => entry.item.curated === true);
  pinned.sort((left, right) => {
    const priority = (right.item.priority ?? 0) - (left.item.priority ?? 0);
    if (priority !== 0) return priority;
    return compareByScore(left, right);
  });
  const selected = pinned.slice();
  const selectedKeys = new Set(pinned.map((entry) => entry.item.identityKey));
  const quota = new Map();
  for (const source of options.sources) {
    if (source.enabled !== true) continue;
    if (source.kind === "curated") continue;
    if (Number.isFinite(source.quota) && source.quota > 0) quota.set(source.id, source.quota);
  }
  const sourceOrder = options.sources.filter((source) => source.enabled === true && quota.has(source.id)).map((source) => source.id);
  const queues = new Map();
  for (const sourceId of sourceOrder) {
    const queue = scored
      .filter((entry) => entry.item.curated !== true && entry.item.sources.includes(sourceId))
      .sort(compareByScore);
    queues.set(sourceId, queue.slice());
  }
  // 按 sources.json 里的来源顺序与配额分配：先 1024Store（质量最高），再 dshfind / npm / format-1 索引。
  // 每个来源内部按质量分降序挑选；配额用尽后进入下一个来源，最后仍不足目标时用全局分数补齐。
  const perSourcePicked = new Map(sourceOrder.map((sourceId) => [sourceId, 0]));
  for (const sourceId of sourceOrder) {
    if (selected.length >= target) break;
    const limit = quota.get(sourceId) ?? Number.POSITIVE_INFINITY;
    const queue = queues.get(sourceId);
    while (queue.length > 0 && (perSourcePicked.get(sourceId) ?? 0) < limit && selected.length < target) {
      const candidate = queue.shift();
      if (selectedKeys.has(candidate.item.identityKey)) continue;
      selected.push(candidate);
      selectedKeys.add(candidate.item.identityKey);
      perSourcePicked.set(sourceId, (perSourcePicked.get(sourceId) ?? 0) + 1);
    }
  }
  if (selected.length < target) {
    for (const candidate of scored.slice().sort(compareByScore)) {
      if (selected.length >= target) break;
      if (selectedKeys.has(candidate.item.identityKey)) continue;
      selected.push(candidate);
      selectedKeys.add(candidate.item.identityKey);
    }
  }
  if (selected.length > options.maxItems) selected.length = options.maxItems;
  const pinnedKeys = new Set(pinned.map((entry) => entry.item.identityKey));
  const ordered = selected.slice().sort((left, right) => {
    const leftPinned = pinnedKeys.has(left.item.identityKey);
    const rightPinned = pinnedKeys.has(right.item.identityKey);
    if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
    return compareByScore(left, right);
  });
  const seenIds = new Set();
  const items = ordered.map((entry) => {
    const item = { ...entry.item };
    let id = itemId(item);
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(id + "-" + suffix)) suffix += 1;
      id = id + "-" + suffix;
    }
    seenIds.add(id);
    item.id = id;
    item.score = Math.round(entry.score * 100) / 100;
    delete item.identityKey;
    delete item.sourceSet;
    return item;
  });
  const composition = {};
  for (const source of options.sources) composition[source.id] = 0;
  for (const item of items) {
    const primary = item.curated && item.sources.includes("curated") ? "curated" : pickFirst(item.sources) ?? "unknown";
    composition[primary] = (composition[primary] ?? 0) + 1;
  }
  const overlaps = {};
  for (const source of options.sources) {
    overlaps[source.id] = items.filter((item) => item.sources.includes(source.id)).length;
  }
  return {
    items,
    selection: {
      target,
      selected: items.length,
      pinned: pinned.length,
      perSourcePicked: Object.fromEntries(perSourcePicked),
      composition,
      overlaps,
    },
  };
}