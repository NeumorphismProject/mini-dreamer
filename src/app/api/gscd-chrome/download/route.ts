/**
 * GET|HEAD /api/gscd-chrome/download — GameSaveCloudDisk Chrome for Testing ZIP 下载代理。
 *
 * 线上地址：
 *   https://www.winvpet.top/api/gscd-chrome/download?version=158.0.8127.107
 * 参数：
 *   - version（可选）：Chrome 版本，省略则取官方 Stable 最新版；
 *   - 请求头 Range：透传给上游，并返回 206 + 正确的 Content-Range。
 *
 * ★ 与 gscd-release/download 同一套分片策略：
 *   Serverless 单次响应体约 4.5MB 上限，200MB 的 ZIP 不能整包回吐。
 *   任意 Range 收敛到 chunkBytes()（默认 2MB）一片，返回 206 +
 *   `Content-Range: bytes s-e/<总大小>`；GameSaveCloudDisk v1.53.0 起的
 *   下载器按 Content-Range 自动续取，整包下载 / 断点续传 / 体积校验照常工作。
 *
 * ★ 两种模式（复用环境变量 GSCD_PROXY_MODE）：
 *   - stream（默认）：分片流式转发，国内客户端只连本站；
 *   - redirect：302 到官方 CDN，零字节转发，仅作应急。
 *
 * 安全：版本正则白名单、平台与 CDN 基址硬编码、上游响应域名白名单，
 * 不接受客户端传入任意 URL，接口不可被用作开放代理 / SSRF 跳板。
 */
import { NextRequest } from 'next/server';
import {
  chunkBytes,
  defaultFirstRange,
  normalizeRange,
  ProxyError,
  proxyMode,
} from '@/lib/gscd-release';
import {
  CHROME_ZIP_NAME,
  chromeTotalSize,
  fetchChromeUpstream,
  latestStableVersion,
  resolveChromeVersion,
  upstreamChromeUrl,
} from '@/lib/gscd-chrome';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PASS_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
];

async function cancelBody(resp: Response): Promise<void> {
  try {
    await resp.body?.cancel();
  } catch {
    // 流可能已关闭
  }
}

function errorResponse(err: ProxyError): Response {
  return new Response(
    JSON.stringify({ error: err.message, code: 'GSCD_CHROME_PROXY_ERROR' }),
    {
      status: err.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  );
}

/** 上游忽略 Range 返回整包时的兜底：只读前 n 字节，绝不把 200MB 流交回平台 */
async function readUpTo(resp: Response, n: number): Promise<Uint8Array> {
  const reader = resp.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < n) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const take = Math.min(value.length, n - total);
      chunks.push(value.subarray(0, take));
      total += take;
      if (take < value.length) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** 用上游 Content-Range / Content-Length 校准，再写上确定总数，保证客户端能判断结束 */
function applyContentRange(headers: Headers, upstream: Response, start: number, end: number, total: number): void {
  const raw = upstream.headers.get('content-range');
  let s = start;
  let e = Math.min(end, total - 1);
  if (raw) {
    const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(raw.trim());
    if (m) {
      s = Number(m[1]);
      e = Number(m[2]);
    }
  }
  const len = Number(upstream.headers.get('content-length') || 0);
  if (len > 0) e = s + len - 1;
  e = Math.min(e, total - 1);
  headers.set('Content-Range', `bytes ${s}-${e}/${total}`);
  headers.set('Content-Length', String(Math.max(0, e - s + 1)));
}

function baseHeaders(version: string): Headers {
  const h = new Headers();
  h.set('Cache-Control', 'public, max-age=300');
  h.set('X-GSCD-Proxy', 'chrome-download');
  h.set('X-GSCD-Chrome-Version', version);
  h.set('X-GSCD-Chunk-Bytes', String(chunkBytes()));
  h.set('Accept-Ranges', 'bytes');
  h.set('Content-Disposition', `attachment; filename="${CHROME_ZIP_NAME}"`);
  return h;
}

async function handle(request: NextRequest, isHead: boolean): Promise<Response> {
  try {
    const raw = request.nextUrl.searchParams.get('version') || '';
    const version = raw ? await resolveChromeVersion(raw) : await latestStableVersion();
    const total = await chromeTotalSize(version);
    const headers = baseHeaders(version);

    // ---- 模式一：302 直连（零字节转发，仅应急）----
    if (proxyMode() === 'redirect') {
      headers.set('Location', upstreamChromeUrl(version));
      headers.delete('Accept-Ranges');
      return new Response(null, { status: 302, headers });
    }

    const range = normalizeRange(request.headers.get('range')) || defaultFirstRange();
    if (range.start >= total) {
      headers.set('Content-Range', `bytes */${total}`);
      return new Response(null, { status: 416, headers });
    }
    const askedEnd = Math.min(range.end, total - 1);
    const rangeHeader = `bytes=${range.start}-${askedEnd}`;

    const upstream = await fetchChromeUpstream(version, rangeHeader);
    if (upstream.status !== 200 && upstream.status !== 206) {
      await cancelBody(upstream);
      throw new ProxyError(`Chrome 下载源返回 ${upstream.status}`, 502);
    }

    for (const h of PASS_HEADERS) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }
    if (!headers.has('content-type')) headers.set('Content-Type', 'application/zip');

    // HEAD：不带 Range 时按标准返回 200 + 完整大小
    if (isHead) {
      await cancelBody(upstream);
      if (!request.headers.get('range')) {
        headers.delete('content-range');
        headers.set('Content-Length', String(total));
        return new Response(null, { status: 200, headers });
      }
      applyContentRange(headers, upstream, range.start, askedEnd, total);
      return new Response(null, { status: 206, headers });
    }

    // 上游忽略 Range 返回整包：只读首片并自行构造 206，避免大响应压垮 Serverless
    const upstreamLen = Number(upstream.headers.get('content-length') || 0);
    if (upstream.status === 200 && (!upstreamLen || upstreamLen > chunkBytes())) {
      const bytes = await readUpTo(upstream, chunkBytes());
      if (!bytes.length) throw new ProxyError('上游未返回任何数据', 502);
      const end = Math.min(range.start + bytes.length - 1, total - 1);
      headers.delete('content-range');
      headers.set('Content-Range', `bytes ${range.start}-${end}/${total}`);
      headers.set('Content-Length', String(bytes.length));
      headers.set('Content-Type', 'application/zip');
      // TS 5.9 下 Uint8Array<ArrayBufferLike> 不是合法 BodyInit，显式复制为 ArrayBuffer
      const ab = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(ab).set(bytes);
      return new Response(ab, { status: 206, headers });
    }

    applyContentRange(headers, upstream, range.start, askedEnd, total);
    return new Response(upstream.body, { status: 206, headers });
  } catch (e) {
    const err =
      e instanceof ProxyError
        ? e
        : new ProxyError(e instanceof Error ? e.message : 'Unknown error', 500);
    return errorResponse(err);
  }
}

export function GET(request: NextRequest): Promise<Response> {
  return handle(request, false);
}

export function HEAD(request: NextRequest): Promise<Response> {
  return handle(request, true);
}
