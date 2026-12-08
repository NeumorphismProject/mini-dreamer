/**
 * GameSaveCloudDisk Chrome for Testing 下载代理 —— 公共配置与工具（纯新增模块）。
 *
 * 背景：GameSaveCloudDisk 首次启动时会自动下载 Chrome for Testing 稳定版
 * （约 200MB ZIP），原链路直连 googlechromelabs.github.io 查版本、
 * storage.googleapis.com 下载，国内网络经常失败。本模块让客户端改为经由本站
 * （线上 https://www.winvpet.top，国内可访问）获取「下载地址」并下载二进制。
 *
 * 两个能力（与 gscd-release 代理保持同一套约定）：
 *   - latest   ：按 version 参数（省略则查官方 Stable 索引）返回版本与本站下载地址；
 *   - download ：分片代理 chrome-win64.zip，透传 Range，返回 206 + Content-Range。
 *
 * ★ 为什么必须分片：本站部署在 Serverless 平台，单次响应体约 4.5MB 上限，
 *   不能把 200MB 整包回吐。分片大小复用 GSCD_PROXY_CHUNK_MB（默认 2MB），
 *   由 gscd-release.ts 的 normalizeRange / defaultFirstRange 统一收敛。
 *   客户端（GameSaveCloudDisk v1.53.0 起）按 Content-Range 自动续取，天然适配。
 *
 * 安全约束：
 *   - Chrome 版本严格正则白名单，平台固定 win64，不接受客户端传入任意 URL；
 *   - 上游地址只由「固定 CDN 基址 + 校验过的版本」拼接，并校验最终响应域名；
 *   - 接口不可被用作开放代理 / SSRF 跳板。
 */
import {
  ProxyError,
  chunkBytes,
  proxyMode,
} from '@/lib/gscd-release';

/** Chrome for Testing 官方索引与 CDN（服务端代访问，客户端不直连） */
export const CFT_INDEX_URL =
  'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json';
export const CFT_PUBLIC_BASE = 'https://storage.googleapis.com/chrome-for-testing-public';

/** 目前 GameSaveCloudDisk 只面向 Windows x64，平台与包名均固定，杜绝任意路径 */
export const CHROME_PLATFORM = 'win64';
export const CHROME_ZIP_NAME = 'chrome-win64.zip';

/** 本站代理路径（GameSaveCloudDisk 侧 update_config.json 需与之保持一致） */
export const PROXY_CHROME_LATEST_PATH = '/api/gscd-chrome/latest';
export const PROXY_CHROME_DOWNLOAD_PATH = '/api/gscd-chrome/download';

/** Chrome 版本号形如 158.0.8127.107（允许 3 段，兼容旧索引） */
const VERSION_RE = /^\d+\.\d+\.\d+(?:\.\d+)?$/;
const ALLOWED_UPSTREAM_HOSTS = new Set(['storage.googleapis.com', 'commondatastorage.googleapis.com']);

const INDEX_TIMEOUT_MS = 15_000;
const SIZE_TIMEOUT_MS = 20_000;
const STREAM_TIMEOUT_MS = 90_000;
/** 版本索引与包体大小缓存 5 分钟，减少上游请求 */
const CACHE_TTL_MS = 5 * 60_000;

const INDEX_HEADERS: Record<string, string> = {
  'User-Agent': 'MiniDreamer-GSCD-Chrome-Proxy',
  Accept: 'application/json',
};

/** identity 保证转发的是 ZIP 原始字节，不被传输编码二次压缩 */
const UPSTREAM_HEADERS: Record<string, string> = {
  'User-Agent': 'MiniDreamer-GSCD-Chrome-Proxy',
  Accept: 'application/octet-stream',
  'Accept-Encoding': 'identity',
};

interface CacheEntry<T> {
  data: T;
  expire: number;
}
const stableCache = new Map<string, CacheEntry<string>>();
const sizeCache = new Map<string, CacheEntry<number>>();

/** 校验并规范化版本号；非法输入一律 400，绝不拼进上游 URL */
export function assertChromeVersion(version: string): string {
  const v = (version || '').trim();
  if (!v || v.length > 32 || !VERSION_RE.test(v)) {
    throw new ProxyError(`非法的 Chrome 版本号：${v || '(空)'}`, 400);
  }
  return v;
}

/** 服务端查询 Chrome for Testing 最新稳定版（5 分钟内存缓存） */
export async function latestStableVersion(): Promise<string> {
  const hit = stableCache.get('stable');
  if (hit && hit.expire > Date.now()) return hit.data;

  let resp: Response;
  try {
    resp = await fetch(CFT_INDEX_URL, {
      headers: INDEX_HEADERS,
      cache: 'no-store',
      signal: AbortSignal.timeout(INDEX_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ProxyError(
      `无法连接 Chrome for Testing 版本索引：${e instanceof Error ? e.message : String(e)}`,
      502,
    );
  }
  if (!resp.ok) {
    throw new ProxyError(`Chrome for Testing 版本索引返回 ${resp.status}`, 502);
  }
  let payload: any;
  try {
    payload = await resp.json();
  } catch {
    throw new ProxyError('Chrome for Testing 版本索引内容无法解析', 502);
  }
  const version = String(payload?.channels?.Stable?.version || '').trim();
  if (!VERSION_RE.test(version)) {
    throw new ProxyError('Chrome for Testing 索引中未找到合法的 Stable 版本', 502);
  }
  stableCache.set('stable', { data: version, expire: Date.now() + CACHE_TTL_MS });
  return version;
}

/** version 参数优先；省略时查最新稳定版 */
export async function resolveChromeVersion(requested?: string): Promise<string> {
  return requested ? assertChromeVersion(requested) : await latestStableVersion();
}

/** 构造上游 ZIP 地址：固定基址 + 白名单版本 + 固定平台，绝不使用客户端 URL */
export function upstreamChromeUrl(version: string): string {
  const v = assertChromeVersion(version);
  return `${CFT_PUBLIC_BASE}/${v}/${CHROME_PLATFORM}/${CHROME_ZIP_NAME}`;
}

function assertUpstreamHost(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ProxyError('上游下载地址非法', 502);
  }
  if (parsed.protocol !== 'https:') {
    throw new ProxyError('上游下载地址协议不合法', 502);
  }
  const host = parsed.hostname.toLowerCase();
  const allowed =
    ALLOWED_UPSTREAM_HOSTS.has(host) ||
    host === 'googleapis.com' ||
    host.endsWith('.googleapis.com');
  if (!allowed) {
    throw new ProxyError('上游重定向目标不在允许域名内，已拒绝转发', 502);
  }
}

/** 解析 Content-Range 中的总大小，形如 `bytes 0-0/215816316` */
function totalFromContentRange(value: string | null): number {
  if (!value) return 0;
  const m = /\/(\d+)\s*$/.exec(value.trim());
  if (!m) return 0;
  const total = Number(m[1]);
  return Number.isSafeInteger(total) && total > 0 ? total : 0;
}

/**
 * 探测上游 ZIP 总大小：优先 HEAD Content-Length，失败再用 `Range: bytes=0-0`
 * 的 206 Content-Range 取总数。客户端必须拿到确定总数才能判断分片何时结束。
 */
async function probeTotalSize(url: string): Promise<number> {
  try {
    const head = await fetch(url, {
      method: 'HEAD',
      headers: UPSTREAM_HEADERS,
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(SIZE_TIMEOUT_MS),
    });
    assertUpstreamHost(head.url || url);
    const len = Number(head.headers.get('content-length') || 0);
    if (Number.isSafeInteger(len) && len > 0) return len;
  } catch {
    // HEAD 不可用或没有 Content-Length：继续用 Range 探测
  }

  let probe: Response;
  try {
    probe = await fetch(url, {
      headers: { ...UPSTREAM_HEADERS, Range: 'bytes=0-0' },
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(SIZE_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ProxyError(
      `无法连接 Chrome for Testing 下载源：${e instanceof Error ? e.message : String(e)}`,
      502,
    );
  }
  assertUpstreamHost(probe.url || url);
  const total = totalFromContentRange(probe.headers.get('content-range'));
  probe.body?.cancel().catch(() => {});
  if (!total) {
    throw new ProxyError(`无法获取 Chrome 包总大小（上游返回 ${probe.status}）`, 502);
  }
  return total;
}

/** 带缓存的总大小查询 */
export async function chromeTotalSize(version: string): Promise<number> {
  const v = assertChromeVersion(version);
  const hit = sizeCache.get(v);
  if (hit && hit.expire > Date.now()) return hit.data;
  const total = await probeTotalSize(upstreamChromeUrl(v));
  sizeCache.set(v, { data: total, expire: Date.now() + CACHE_TTL_MS });
  return total;
}

/** 带 Range 请求上游 ZIP，返回原始 Response（body 交由路由流式转发） */
export async function fetchChromeUpstream(version: string, range: string): Promise<Response> {
  const url = upstreamChromeUrl(version);
  let resp: Response;
  try {
    resp = await fetch(url, {
      headers: { ...UPSTREAM_HEADERS, Range: range },
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ProxyError(
      `无法连接 Chrome for Testing 下载源：${e instanceof Error ? e.message : String(e)}`,
      502,
    );
  }
  try {
    assertUpstreamHost(resp.url || url);
  } catch (e) {
    resp.body?.cancel().catch(() => {});
    throw e;
  }
  return resp;
}

/** 构造可供客户端直接使用的「本站代理下载地址」 */
export function buildChromeDownloadUrl(base: string, version: string): string {
  const q = new URLSearchParams({ version: assertChromeVersion(version) });
  return `${base}${PROXY_CHROME_DOWNLOAD_PATH}?${q.toString()}`;
}

/** 与 Release 代理共用同一组分片/模式配置，便于统一运维 */
export function chromeChunkBytes(): number {
  return chunkBytes();
}
export function chromeProxyMode(): 'stream' | 'redirect' {
  return proxyMode();
}
