/**
 * GET /api/gscd-chrome/latest — GameSaveCloudDisk Chrome for Testing 下载地址查询代理。
 *
 * 线上地址：https://www.winvpet.top/api/gscd-chrome/latest
 * 可选参数：version=158.0.8127.107（指定版本；省略则服务端查询官方 Stable 索引）
 *
 * 返回体中的 download_url 指向本站 /api/gscd-chrome/download，客户端拿到后
 * 直接下载即走国内可访问的代理；不再直连 storage.googleapis.com。
 *
 * 纯新增路由：不引用、不修改任何现有业务代码。
 */
import { NextRequest, NextResponse } from 'next/server';
import { chunkBytes, ProxyError, proxyBaseUrl, proxyMode } from '@/lib/gscd-release';
import {
  assertChromeVersion,
  buildChromeDownloadUrl,
  CHROME_PLATFORM,
  CHROME_ZIP_NAME,
  chromeTotalSize,
  latestStableVersion,
  PROXY_CHROME_DOWNLOAD_PATH,
} from '@/lib/gscd-chrome';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const raw = request.nextUrl.searchParams.get('version') || '';
    const version = raw ? assertChromeVersion(raw) : await latestStableVersion();
    const base = proxyBaseUrl(request);

    // 体积仅用于客户端展示进度；上游探测失败不阻断「拿到下载地址」这件事
    let size = 0;
    try {
      size = await chromeTotalSize(version);
    } catch {
      size = 0;
    }

    return NextResponse.json(
      {
        version,
        platform: CHROME_PLATFORM,
        filename: CHROME_ZIP_NAME,
        size,
        download_url: buildChromeDownloadUrl(base, version),
        proxy: {
          base_url: base,
          download_endpoint: `${base}${PROXY_CHROME_DOWNLOAD_PATH}`,
          via: 'mini-dreamer gscd-chrome proxy',
          index_cache_seconds: 300,
          /** 单次分片大小：客户端据此按 Content-Range 续取 */
          chunk_bytes: chunkBytes(),
          mode: proxyMode(),
        },
      },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=60',
          'X-GSCD-Proxy': 'chrome-latest',
        },
      },
    );
  } catch (e) {
    const err =
      e instanceof ProxyError
        ? e
        : new ProxyError(e instanceof Error ? e.message : 'Unknown error', 500);
    return NextResponse.json(
      { error: err.message, code: 'GSCD_CHROME_PROXY_ERROR' },
      { status: err.status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
