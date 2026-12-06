/**
 * GameSaveCloudDisk Release 代理 —— 公共配置与工具（纯新增模块，不改动任何现有代码）。
 *
 * 目的：让国内客户端经由本站（线上为 https://www.winvpet.top）访问
 * GameSaveCloudDisk 在 GitHub 上「相应版本」的 Release 信息与 ZIP 更新包，
 * 绕开国内直连 api.github.com / github.com release 下载链路不通的问题。
 *
 * 两个能力：
 *   - latest   ：查询 Release 元数据，并把 assets[].browser_download_url 重写为本站下载地址；
 *   - download ：代理 ZIP 二进制，透传 Range，支持 GameSaveCloudDisk 的 8 连接分段下载。
 *
 * ★ Serverless 适配（本版重点）：
 *   Vercel / Coze 等 Serverless 函数对「单次响应体」有大小限制（Vercel Node 函数约 4.5MB），
 *   直接把 77MB 的 ZIP 整包流式转发会被平台截断或超时。因此本模块对 Range 做「分片截断」：
 *   无论客户端请求多大范围（如 4MB 段），服务端只向上游请求不超过 GSCD_PROXY_CHUNK_MB
 *   （默认 2MB）的一段，并返回 206 + 正确的 Content-Range。
 *   GameSaveCloudDisk 的分段引擎会按 Content-Range 自动续取剩余部分，天然适配，
 *   客户端无需任何改动即可完成整包下载、断点续传与 sha256 校验。
 *
 * 安全约束：
 *   - 仓库 owner/name 硬编码白名单，不接受请求参数指定任意仓库；
 *   - tag 与资产文件名均做严格白名单校验；
 *   - 上游地址只取自 GitHub Releases API 返回的 browser_download_url，并校验 302 目标域名白名单，
 *     绝不拼接客户端传入的 URL —— 避免本接口被当作开放代理 / SSRF 跳板。
 */
import type { NextRequest } from 'next/server';

/** 被代理的目标仓库（固定白名单，禁止由请求参数覆盖） */
export const GITHUB_OWNER = 'AiVisualStoryNote';
export const GITHUB_REPO = 'GameSaveCloudDisk';
export const GITHUB_REPO_FULL = `${GITHUB_OWNER}/${GITHUB_REPO}`;

export const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_REPO_FULL}/releases`;
export const GITHUB_LATEST_API = `${GITHUB_API_BASE}/latest`;
export const GITHUB_TAG_API = (tag: string): string =>
  `${GITHUB_API_BASE}/tags/${encodeURIComponent(tag)}`;
export const GITHUB_DOWNLOAD_BASE = `https://github.com/${GITHUB_REPO_FULL}/releases/download`;

/** 本站代理路径（GameSaveCloudDisk 侧 update_config.json 需与之保持一致） */
export const PROXY_LATEST_PATH = '/api/gscd-release/latest';
export const PROXY_DOWNLOAD_PATH = '/api/gscd-release/download';

const GITHUB_API_HEADERS: Record<string, string> = {
  'User-Agent': 'MiniDreamer-GSCD-Release-Proxy',
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
};

/** identity 保证转发的是 ZIP 原始字节，不被传输编码二次压缩 */
const UPSTREAM_HEADERS: Record<string, string> = {
  'User-Agent': 'MiniDreamer-GSCD-Release-Proxy',
  Accept: 'application/octet-stream',
  'Accept-Encoding': 'identity',
};

const API_TIMEOUT_MS = 15_000;
const RESOLVE_TIMEOUT_MS = 20_000;
const STREAM_TIMEOUT_MS = 90_000;
/** Release 元数据缓存 5 分钟，显著降低 GitHub API 匿名限额消耗 */
const RELEASE_TTL_MS = 5 * 60_000;
/** GitHub 签名直链缓存 30 分钟（官方签名有效期约 1 小时） */
const SIGNED_TTL_MS = 30 * 60_000;

const ALLOWED_ASSET_HOSTS = new Set([
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);

const TAG_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.\-]+)?$/;
const ASSET_RE = /^GameSaveCloudDisk_v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.\-]+)?\.zip$/;

/** 单次向上游请求的最大字节数：默认 2MB，留足余量避开 Serverless 4.5MB 响应限制 */
export function chunkBytes(): number {
  const raw = Number(process.env.GSCD_PROXY_CHUNK_MB || '2');
  const mb = Number.isFinite(raw) ? Math.min(8, Math.max(1, raw)) : 2;
  return Math.floor(mb * 1024 * 1024);
}

/** download 工作模式：stream（默认，分片转发）| redirect（302 直连签名直链，零字节转发） */
export function proxyMode(): 'stream' | 'redirect' {
  return (process.env.GSCD_PROXY_MODE || '').trim().toLowerCase() === 'redirect'
    ? 'redirect'
    : 'stream';
}

export interface ReleaseAsset {
  name: string;
  size: number;
  digest: string;
  /** 上游原始下载地址（仅服务端内部使用，不下发给客户端） */
  upstream_url: string;
  asset_id: number;
}

export interface ReleaseInfo {
  tag: string;
  version: string;
  published_at: string;
  notes: string;
  assets: ReleaseAsset[];
}

export class ProxyError extends Error {
  constructor(message: string, public status: number = 502) {
    super(message);
    this.name = 'ProxyError';
  }
}

/** 校验并规范化 tag：统一补 v 前缀 */
export function assertTag(tag: string): string {
  const t = (tag || '').trim();
  if (!t || t.length > 64 || !TAG_RE.test(t)) {
    throw new ProxyError(`非法的版本号 tag：${t || '(空)'}`, 400);
  }
  return t.toLowerCase().startsWith('v') ? t : `v${t}`;
}

/** 校验资产文件名（严格白名单，禁止路径穿越与任意文件名） */
export function assertAssetName(name: string): string {
  const n = (name || '').trim();
  if (!n || n.length > 128 || !ASSET_RE.test(n)) {
    throw new ProxyError(`非法的资产文件名：${n || '(空)'}`, 400);
  }
  return n;
}

/**
 * 本站对外基址。优先使用显式环境变量 GSCD_PROXY_BASE_URL（自定义域名 / 反向代理场景），
 * 否则使用当前请求的 origin —— 部署后即 https://www.winvpet.top。
 */
export function proxyBaseUrl(request: NextRequest): string {
  const configured = (process.env.GSCD_PROXY_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return request.nextUrl.origin.replace(/\/+$/, '');
}

/** 构造可供客户端直接使用的「代理下载地址」 */
export function buildProxyDownloadUrl(base: string, tag: string, name: string): string {
  const q = new URLSearchParams({ tag, file: name });
  return `${base}${PROXY_DOWNLOAD_PATH}?${q.toString()}`;
}

export interface RangeSpec {
  /** 实际发给上游的 Range（已按 chunkBytes 截断） */
  header: string;
  start: number;
  end: number;
}

/**
 * 解析客户端 Range 并截断到单次上限。
 *
 * 支持 `bytes=0-4194303` / `bytes=0-` 两种形式；多段 Range 直接忽略（回退按 0 起点）。
 * 返回 null 表示客户端未提供合法 Range —— 此时服务端仍主动按 0 起点取一个分片，
 * 绝不向上游请求整包（避免 77MB 响应压垮 Serverless 函数）。
 */
export function normalizeRange(raw: string | null): RangeSpec | null {
  const m = /^bytes=(\d+)-(\d*)$/.exec((raw || '').trim());
  if (!m) return null;
  const start = Number(m[1]);
  if (!Number.isSafeInteger(start) || start < 0) return null;
  const askedEnd = m[2] ? Number(m[2]) : null;
  if (askedEnd !== null && (!Number.isSafeInteger(askedEnd) || askedEnd < start)) return null;
  const end = Math.min(askedEnd ?? Infinity, start + chunkBytes() - 1);
  return { header: `bytes=${start}-${end}`, start, end };
}

/** 无 Range 或非法 Range 时使用的默认首片 */
export function defaultFirstRange(): RangeSpec {
  return { header: `bytes=0-${chunkBytes() - 1}`, start: 0, end: chunkBytes() - 1 };
}

function githubToken(): string {
  return (process.env.GITHUB_TOKEN || process.env.GSCD_GITHUB_TOKEN || '').trim();
}

interface CacheEntry<T> {
  data: T;
  expire: number;
}
const releaseCache = new Map<string, CacheEntry<ReleaseInfo>>();
const signedCache = new Map<string, CacheEntry<string>>();

async function fetchReleaseJson(url: string): Promise<any> {
  const headers: Record<string, string> = { ...GITHUB_API_HEADERS };
  const token = githubToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let resp: Response;
  try {
    resp = await fetch(url, {
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ProxyError(
      `无法连接 GitHub Releases API：${e instanceof Error ? e.message : String(e)}`,
      502,
    );
  }
  if (!resp.ok) {
    throw new ProxyError(`GitHub Releases API 返回 ${resp.status}`, resp.status === 404 ? 404 : 502);
  }
  try {
    return await resp.json();
  } catch {
    throw new ProxyError('GitHub Releases API 返回内容无法解析', 502);
  }
}

/** 查询指定版本（tag 为空则 latest）的 Release，规范化为内部结构（5 分钟内存缓存） */
export async function fetchRelease(tag?: string): Promise<ReleaseInfo> {
  const key = tag || 'latest';
  const hit = releaseCache.get(key);
  if (hit && hit.expire > Date.now()) return hit.data;

  const payload = await fetchReleaseJson(tag ? GITHUB_TAG_API(tag) : GITHUB_LATEST_API);
  const rawTag = String(payload?.tag_name || '').trim();
  const assets: ReleaseAsset[] = (Array.isArray(payload?.assets) ? payload.assets : [])
    .map((a: any) => ({
      name: String(a?.name || ''),
      size: Number(a?.size) || 0,
      digest: String(a?.digest || ''),
      upstream_url: String(a?.browser_download_url || ''),
      asset_id: Number(a?.id) || 0,
    }))
    .filter(
      (a: ReleaseAsset) =>
        ASSET_RE.test(a.name) && a.upstream_url.startsWith(`${GITHUB_DOWNLOAD_BASE}/`),
    );

  const info: ReleaseInfo = {
    tag: rawTag,
    version: rawTag.replace(/^[vV]/, ''),
    published_at: String(payload?.published_at || ''),
    notes: String(payload?.body || ''),
    assets,
  };
  releaseCache.set(key, { data: info, expire: Date.now() + RELEASE_TTL_MS });
  return info;
}

/**
 * 解析 GitHub browser_download_url 的 302 签名直链并缓存。
 * 手动处理重定向是为了：只取响应头、不拉 ZIP；校验目标域名；后续 Range 请求命中同一条直链。
 */
export async function resolveUpstreamAssetUrl(
  release: ReleaseInfo,
  name: string,
  force = false,
): Promise<string> {
  const asset = release.assets.find((a) => a.name === name);
  if (!asset) {
    throw new ProxyError(`版本 ${release.tag || 'latest'} 下不存在资产 ${name}`, 404);
  }
  const key = `${release.tag}|${name}`;
  if (!force) {
    const cached = signedCache.get(key);
    if (cached && cached.expire > Date.now()) return cached.data;
  }

  let resp: Response;
  try {
    resp = await fetch(asset.upstream_url, {
      headers: UPSTREAM_HEADERS,
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ProxyError(
      `无法连接 GitHub 下载地址：${e instanceof Error ? e.message : String(e)}`,
      502,
    );
  }
  const location = resp.headers.get('location');
  resp.body?.cancel().catch(() => {});
  if (resp.status !== 200 && resp.status !== 301 && resp.status !== 302 && resp.status !== 307) {
    throw new ProxyError(`GitHub 下载地址返回 ${resp.status}`, 502);
  }

  let url = asset.upstream_url;
  if (location) {
    try {
      url = new URL(location, asset.upstream_url).toString();
    } catch {
      url = asset.upstream_url;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ProxyError('上游下载地址非法', 502);
  }
  if (!ALLOWED_ASSET_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new ProxyError('上游重定向目标不在允许域名内，已拒绝转发', 502);
  }
  signedCache.set(key, { data: url, expire: Date.now() + SIGNED_TTL_MS });
  return url;
}

/** 带 Range 请求上游资产，返回原始 Response（body 交由路由流式转发） */
export async function fetchUpstreamAsset(url: string, range: string): Promise<Response> {
  const headers: Record<string, string> = { ...UPSTREAM_HEADERS, Range: range };
  try {
    return await fetch(url, {
      headers,
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ProxyError(
      `无法连接 GitHub 资产服务器：${e instanceof Error ? e.message : String(e)}`,
      502,
    );
  }
}

/** 取资产的原始 GitHub 下载地址（供 redirect 模式使用） */
export function upstreamDownloadUrl(release: ReleaseInfo, name: string): string {
  const asset = release.assets.find((a) => a.name === name);
  if (!asset) throw new ProxyError(`版本 ${release.tag} 下不存在资产 ${name}`, 404);
  return asset.upstream_url;
}
