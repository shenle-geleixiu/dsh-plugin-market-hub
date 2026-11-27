#!/usr/bin/env node
/**
 * 把 deploy/netlify/ 目录打包成 zip，通过 Netlify API 部署到指定站点。
 *
 * 用法：
 *   NETLIFY_AUTH_TOKEN=xxx node scripts/deploy-netlify.mjs [--site-id <id>] [--dir deploy/netlify] [--dry-run]
 *
 * 参数：
 *   --site-id   站点 id（默认读环境变量 NETLIFY_SITE_ID，再退回到仓库内默认站点）
 *   --dir       要部署的目录（默认 deploy/netlify）
 *   --dry-run   只打包，不上传
 *
 * 退出码：0 成功；1 失败（便于计划任务 / CI 判断）。
 */
import { readFile, readdir, stat, mkdtemp, writeFile, rm } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDeflateRaw } from "node:zlib";
import { pipeline } from "node:stream/promises";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_SITE_ID = process.env.NETLIFY_SITE_ID ?? "e42c1d51-7784-4094-8774-586f2c54ad95";

function arg(name, fallback) {
  const index = process.argv.indexOf("--" + name);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback;
}
const dryRun = process.argv.includes("--dry-run");
const siteId = arg("site-id", DEFAULT_SITE_ID);
const dir = path.resolve(ROOT, arg("dir", "deploy/netlify"));
const token = process.env.NETLIFY_AUTH_TOKEN ?? "";

if (!token && !dryRun) {
  console.error("[deploy-netlify] 缺少 NETLIFY_AUTH_TOKEN 环境变量（可在 .secrets/netlify-token.txt 里保存并由脚本注入）");
  process.exit(1);
}

/** 极简 zip 写入器：只处理 store（不压缩）条目，足够 Netlify 使用。 */
async function collectFiles(baseDir, prefix = "") {
  const entries = [];
  for (const name of await readdir(path.join(baseDir, prefix), { withFileTypes: true })) {
    const relative = prefix === "" ? name.name : prefix + "/" + name.name;
    const absolute = path.join(baseDir, relative);
    if (name.isDirectory()) entries.push(...(await collectFiles(baseDir, relative)));
    else entries.push({ relative, absolute });
  }
  return entries;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function writeZip(target, files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const data = await readFile(file.absolute);
    const nameBuffer = Buffer.from(file.relative.replace(/\\/gu, "/"), "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(0, 8); // store
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuffer, data);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(0, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBuffer.length, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE(0, 38);
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }
  const centralSize = central.reduce((sum, buffer) => sum + buffer.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  await writeFile(target, Buffer.concat([...chunks, ...central, end]));
}

async function main() {
  await stat(path.join(dir, "catalog-source.json"));
  const files = await collectFiles(dir);
  if (files.length === 0) throw new Error("deploy 目录为空: " + dir);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "dsh-market-hub-"));
  const zipPath = path.join(tmpDir, "netlify-site.zip");
  await writeZip(zipPath, files);
  const size = (await stat(zipPath)).size;
  console.log("[deploy-netlify] files=" + files.length + " zipBytes=" + size + " dir=" + dir);
  if (dryRun) {
    console.log("[deploy-netlify] dry-run，跳过上传；zip 在 " + zipPath);
    return;
  }
  const zipBuffer = await readFile(zipPath);
  const response = await fetch("https://api.netlify.com/api/v1/sites/" + siteId + "/deploys", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/zip" },
    body: zipBuffer,
  });
  const text = await response.text();
  if (!response.ok) throw new Error("Netlify 部署失败 HTTP " + response.status + ": " + text.slice(0, 300));
  const deploy = JSON.parse(text);
  console.log("[deploy-netlify] deploy id=" + deploy.id + " state=" + deploy.state + " url=" + (deploy.ssl_url ?? deploy.url));
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const current = await fetch("https://api.netlify.com/api/v1/deploys/" + deploy.id, {
      headers: { authorization: "Bearer " + token },
    });
    const value = await current.json();
    console.log("[deploy-netlify] state=" + value.state + (value.error_message ? " error=" + value.error_message : ""));
    if (value.state === "ready") { console.log("[deploy-netlify] 部署完成"); await rm(tmpDir, { recursive: true, force: true }); return; }
    if (value.state === "error") throw new Error("Netlify 部署报错: " + (value.error_message ?? "unknown"));
  }
  throw new Error("Netlify 部署超时");
}

await main();
