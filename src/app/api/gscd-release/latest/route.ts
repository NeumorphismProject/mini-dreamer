/**
 * GET /api/gscd-release/latest — GameSaveCloudDisk Release 版本/下载地址查询代理。
 *
 * 线上地址：https://www.winvpet.top/api/gscd-release/latest
 * 可选参数：tag=v1.30.0（指定版本；省略则查询 GitHub 最新 Release）
 *
 * 返回结构与 GitHub `GET /repos/{owner}/{repo}/releases/latest` 兼容
 * （tag_name / body / published_at / assets[]），因此 GameSaveCloudDisk 客户端零改动即可接入；
 * 唯一关键差异：assets[].browser_download_url 已重写为「本站代理下载地址」。
 *
 * 纯新增路由：不引用、不修改任何现有业务代码。
 */
import { NextRequest, NextResponse } from 'next/server';
import {
  assertTag,
  buildProxyDownloadUrl,
  chunkBytes,
  fetchRelease,
  GITHUB_REPO_FULL,
  PROXY_DOWNLOAD_PATH,
  proxyMode,
  ProxyError,
  proxyBaseUrl,
} from '@/lib/gscd-release';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const rawTag = request.nextUrl.searchParams.get('tag') || '';
    const tag = rawTag ? assertTag(rawTag) : undefined;
    const release = await fetchRelease(tag);
    const base = proxyBaseUrl(request);

    const body = {
      // ---- 与 GitHub Releases API 兼容的字段 ----
      tag_name: release.tag,
      name: `GameSaveCloudDisk v${release.version}`,
      published_at: release.published_at,
      body: release.notes,
      assets: release.assets.map((a) => ({
        id: a.asset_id,
        name: a.name,
        size: a.size,
        digest: a.digest,
        content_type: 'application/zip',
        state: 'uploaded',
        browser_download_url: buildProxyDownloadUrl(base, release.tag, a.name),
      })),
      // ---- 代理附加元信息（附加字段，不影响兼容解析）----
      proxy: {
        repository: GITHUB_REPO_FULL,
        base_url: base,
        download_endpoint: `${base}${PROXY_DOWNLOAD_PATH}`,
        via: 'mini-dreamer gscd-release proxy',
        release_cache_seconds: 300,
        /** 单次分片大小：客户端可据此调整分段策略 */
        chunk_bytes: chunkBytes(),
        mode: proxyMode(),
      },
    };

    return NextResponse.json(body, {
      headers: {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=60',
        'X-GSCD-Proxy': 'latest',
      },
    });
  } catch (e) {
    const err =
      e instanceof ProxyError
        ? e
        : new ProxyError(e instanceof Error ? e.message : 'Unknown error', 500);
    return NextResponse.json(
      { error: err.message, code: 'GSCD_PROXY_ERROR' },
      { status: err.status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
