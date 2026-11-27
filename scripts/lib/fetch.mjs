/**
 * 串行、带限速与重试的 JSON 抓取器。
 *
 * - 所有请求走同一个 Promise 队列，请求间隔不小于 delayMs（避免打爆上游）。
 * - 单源失败由调用方捕获，不阻塞整个构建。
 * - 支持 --offline：从之前保存的原始响应缓存重放，方便离线调试与压测。
 *
 * 在需要系统代理的机器上，用 Node >= 24 的 NODE_USE_ENV_PROXY=1
 * 或 node --use-env-proxy 运行，内置 fetch 才会读取 HTTP_PROXY / HTTPS_PROXY。
 */

import { sleep } from "./util.mjs";

export class FetchError extends Error {
  constructor(url, message) {
    super("抓取失败 " + url + "：" + message);
    this.name = "FetchError";
    this.url = url;
  }
}

export class FetchCache {
  constructor(entries = {}) {
    this.entries = entries;
  }

  get(url) {
    return Object.prototype.hasOwnProperty.call(this.entries, url) ? this.entries[url] : undefined;
  }

  set(url, json) {
    this.entries[url] = json;
  }

  toJSON() {
    return { savedAt: new Date().toISOString(), responses: this.entries };
  }

  static fromJSON(value) {
    if (!value || typeof value !== "object" || typeof value.responses !== "object") return new FetchCache();
    return new FetchCache(value.responses);
  }
}

export class Fetcher {
  constructor(options = {}) {
    this.delayMs = options.delayMs ?? 300;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.retries = options.retries ?? 2;
    this.userAgent = options.userAgent ?? "dsh-market-hub/0.1 (+https://github.com/dsh-market-hub)";
    this.offline = options.offline === true;
    this.cache = options.cache ?? new FetchCache();
    this.requests = 0;
    this.cacheHits = 0;
    this.bytes = 0;
    this.failures = [];
    this.queue = Promise.resolve();
    this.lastRequestAt = 0;
  }

  /**
   * 读取一个 JSON 地址。同一时刻只有一个真实请求在飞行中。
   * 失败时不缓存，供上层记录到构建报告。
   */
  getJson(url, label = url) {
    const task = this.queue.then(() => this.#run(url, label));
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  async #run(url, label) {
    if (this.offline) {
      const cached = this.cache.get(url);
      if (cached === undefined) throw new FetchError(url, "离线模式下没有缓存响应");
      this.cacheHits += 1;
      return cached;
    }
    let lastError;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      const wait = Math.max(0, this.lastRequestAt + this.delayMs - Date.now());
      if (wait > 0) await sleep(wait);
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error("timeout")), this.timeoutMs);
        this.lastRequestAt = Date.now();
        this.requests += 1;
        let response;
        try {
          response = await fetch(url, {
            method: "GET",
            redirect: "follow",
            headers: {
              accept: "application/json, application/*+json;q=0.9",
              "user-agent": this.userAgent,
            },
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
        if (!response.ok) {
          throw new FetchError(url, "HTTP " + response.status);
        }
        const text = await response.text();
        this.bytes += Buffer.byteLength(text, "utf8");
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          throw new FetchError(url, "响应不是合法 JSON");
        }
        this.cache.set(url, json);
        return json;
      } catch (error) {
        lastError = error;
        if (attempt < this.retries) await sleep(this.delayMs * (attempt + 1));
      }
    }
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    this.failures.push({ url, label, message });
    throw lastError instanceof FetchError ? lastError : new FetchError(url, message);
  }
}
