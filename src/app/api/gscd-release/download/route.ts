/**
 * GET|HEAD /api/gscd-release/download — GameSaveCloudDisk Release ZIP 下载代理（核心）。
 *
 * 线上地址：
 *   https://www.winvpet.top/api/gscd-release/download?tag=v1.30.0&file=GameSaveCloudDisk_v1.30.0.zip
 * 参数：
 *   - file（必填）：ZIP 资产文件名，须为 GameSaveCloudDisk_v<版本>.zip 且真实存在于该 tag；
 *   - tag（可选）：版本号，省略则取最新 Release；
 *   - 请求头 Range：透传给上游，返回 206 + Content-Range。
 *
 * ★ 为什么必须「分片截断」：
 *   GameSaveCloudDisk 使用 8 连接 × 4MB 分段下载，而本站部署在 Serverless 平台
 *   （Vercel Node 函数单次响应体约 4.5MB 上限）。若原样转发 4MB 段尚且贴近上限，
 *   一旦出现「不带 Range 的整包请求」就会尝试返回 77MB 而必然失败。
 *   本路由把任意 Range 收敛到不超过 chunkBytes()（默认 2MB）的一片，返回 206 +
 *   正确的 Content-Range；客户端分段引擎会据 Content-Range 自动续取剩余字节，
 *   因此整包下载、断点续传、sha256 校验全部照常工作，客户端零改动。
 *
 * ★ 两种工作模式（环境变量 GSCD_PROXY_MODE）：
 *   - stream（默认）：分片流式转发，国内客户端只连本站，服务端代访问 GitHub；
 *   - redirect：只返回 302 到 GitHub 下载地址，零字节转发，用于服务端无法访问 GitHub
 *     但客户端可直连的应急场景（可通过 GSCD_PROXY_MODE=redirect 一键切换）。
 *
 * 安全：仓库、tag、资产名均为白名单校验；上游地址只来自 GitHub Releases API，
 * 且校验 302 目标域名白名单；不接受客户端传入任意 URL。
 */
import { NextRequest } from 'next/server';
import {
  assertAssetName,
  assertTag,
  chunkBytes,
  defaultFirstRange,
  fetchRelease,
  fetchUpstreamAsset,
  normalizeRange,
  proxyMode,
  ProxyError,
  resolveUpstreamAssetUrl,
  upstreamDownloadUrl,
} from '@/lib/gscd-release';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 只透传必要的响应头，避免 Content-Encoding / Transfer-Encoding 混淆导致字节被二次处理 */
const PASS_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'content-disposition',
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
    JSON.stringify({ error: err.message, code: 'GSCD_PROXY_ERROR' }),
    {
      status: err.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  );
}

/** 上游忽略 Range 返回整包时的兜底：只读前 n 字节，绝不把 77MB 流交回平台 */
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

function baseHeaders(releaseTag: string): Headers {
  const h = new Headers();
  h.set('Cache-Control', 'public, max-age=300');
  h.set('X-GSCD-Proxy', 'download');
  h.set('X-GSCD-Release-Tag', releaseTag);
  h.set('X-GSCD-Chunk-Bytes', String(chunkBytes()));
  h.set('Accept-Ranges', 'bytes');
  return h;
}

async function handle(request: NextRequest, isHead: boolean): Promise<Response> {
  try {
    const rawTag = request.nextUrl.searchParams.get('tag') || '';
    const name = assertAssetName(request.nextUrl.searchParams.get('file') || '');
    const tag = rawTag ? assertTag(rawTag) : undefined;
    const release = await fetchRelease(tag);
    const assetSize = release.assets.find((a) => a.name === name)?.size || 0;

    // ---- 模式一：302 直连（零字节转发，服务端不接触 ZIP 内容）----
    if (proxyMode() === 'redirect') {
      const headers = baseHeaders(release.tag);
      headers.set('Location', upstreamDownloadUrl(release, name));
      headers.set('Cache-Control', 'public, max-age=300');
      headers.delete('Accept-Ranges');
      return new Response(null, { status: 302, headers });
    }

    // ---- 模式二：分片流式转发 ----
    const range = normalizeRange(request.headers.get('range')) || defaultFirstRange();
    let upstreamUrl = await resolveUpstreamAssetUrl(release, name);
    let upstream = await fetchUpstreamAsset(upstreamUrl, range.header);

    // 签名直链过期：强制重新解析一次再试
    if (upstream.status === 401 || upstream.status === 403) {
      await cancelBody(upstream);
      upstreamUrl = await resolveUpstreamAssetUrl(release, name, true);
      upstream = await fetchUpstreamAsset(upstreamUrl, range.header);
    }
    if (upstream.status !== 200 && upstream.status !== 206) {
      await cancelBody(upstream);
      throw new ProxyError(`GitHub 资产服务器返回 ${upstream.status}`, 502);
    }

    const headers = baseHeaders(release.tag);
    for (const h of PASS_HEADERS) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }
    if (!headers.has('content-type')) headers.set('Content-Type', 'application/zip');

    // HEAD：不带 Range 时按标准返回 200 + 完整大小（便于通用下载器探测）
    if (isHead) {
      await cancelBody(upstream);
      if (!request.headers.get('range')) {
        headers.delete('content-range');
        if (assetSize > 0) headers.set('Content-Length', String(assetSize));
        return new Response(null, { status: 200, headers });
      }
      return new Response(null, { status: upstream.status === 206 ? 206 : 200, headers });
    }

    // 上游忽略 Range 返回整包：只读首片并自行构造 206，避免大响应压垮 Serverless
    const upstreamLen = Number(upstream.headers.get('content-length') || 0);
    if (upstream.status === 200 && (!upstreamLen || upstreamLen > chunkBytes())) {
      const bytes = await readUpTo(upstream, chunkBytes());
      if (!bytes.length) throw new ProxyError('上游未返回任何数据', 502);
      headers.delete('content-range');
      headers.set('Content-Range', `bytes 0-${bytes.length - 1}/${assetSize || bytes.length}`);
      headers.set('Content-Length', String(bytes.length));
      headers.set('Content-Type', 'application/zip');
      // TS 5.9 下 Uint8Array<ArrayBufferLike> 不是合法 BodyInit，显式复制为 ArrayBuffer
      const ab = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(ab).set(bytes);
      return new Response(ab, { status: 206, headers });
    }

    const status = upstream.status === 206 ? 206 : 200;
    return new Response(upstream.body, { status, headers });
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
