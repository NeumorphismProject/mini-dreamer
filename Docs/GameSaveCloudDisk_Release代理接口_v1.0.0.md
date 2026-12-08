# GameSaveCloudDisk 代理接口说明

- **版本**：v1.1.0
- **日期**：2026-12-09
- **所属项目**：mini-dreamer（`https://www.winvpet.top` 部署的官网项目）
- **对接方**：GameSaveCloudDisk 应用（自动更新 + Chrome for Testing 内置浏览器下载）

> 本文原名「GameSaveCloudDisk Release 代理接口说明」。v1.1.0 起同一站点新增 **Chrome 下载地址代理**，按维护约定**沿用本文件更新**，不另建新文档；文件名中的 `v1.0.0` 是历史文件名，内容版本一律以本页顶部为准。

## 1. 背景与目标

GameSaveCloudDisk 有两处下载链路在国内经常不通：

1. **自动更新**：直连 `api.github.com` 查版本、直连 `github.com` 下载 Release ZIP；
2. **内置浏览器**：首次启动需要下载 Chrome for Testing 稳定版（约 200MB ZIP），原本直连 `googlechromelabs.github.io` 查版本、`storage.googleapis.com` 下载，国内用户常卡在「下载内置浏览器失败」。

本站点（`https://www.winvpet.top`，国内可访问）代客户端访问海外上游，客户端只连国内站点：

```
                                        ┌──> GitHub Releases          (gscd-release/*)
GameSaveCloudDisk  ──HTTPS──>  winvpet.top
                                        └──> Chrome for Testing CDN   (gscd-chrome/*)
   （只连国内站点）         （代理服务端）          （海外上游）
```

`simple_saas` 仓库中的同名接口为误加，本项目（mini-dreamer）才是线上实际部署的仓库。

## 2. 接口清单

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/gscd-release/latest` | 查询最新（或指定版本）Release 元数据，返回已重写为本站的下载地址 |
| GET / HEAD | `/api/gscd-release/download` | 代理下载 Release ZIP，透传 Range，返回 206 分片 |
| GET | `/api/gscd-chrome/latest` | 查询 Chrome for Testing 版本与**本站下载地址**（可选 `version` 指定版本） |
| GET / HEAD | `/api/gscd-chrome/download` | 代理下载 `chrome-win64.zip`，透传 Range，返回 206 分片 |

四个路由均为**纯新增**，不修改任何现有业务代码，位于：

```
src/app/api/gscd-release/latest/route.ts
src/app/api/gscd-release/download/route.ts
src/lib/gscd-release.ts
src/app/api/gscd-chrome/latest/route.ts
src/app/api/gscd-chrome/download/route.ts
src/lib/gscd-chrome.ts
```

### 2.1 GET /api/gscd-release/latest

**参数**

| 参数 | 必填 | 说明 |
|------|------|------|
| `tag` | 否 | 指定版本，如 `v1.30.0` 或 `1.30.0`；省略则查最新 Release |

**响应**（与 GitHub `releases/latest` 兼容，客户端解析逻辑零改动）

```json
{
  "tag_name": "v1.30.0",
  "name": "GameSaveCloudDisk v1.30.0",
  "published_at": "2026-12-06T...",
  "body": "Release 说明（markdown）",
  "assets": [
    {
      "id": 123456,
      "name": "GameSaveCloudDisk_v1.30.0.zip",
      "size": 80664047,
      "digest": "sha256:...",
      "content_type": "application/zip",
      "state": "uploaded",
      "browser_download_url": "https://www.winvpet.top/api/gscd-release/download?tag=v1.30.0&file=GameSaveCloudDisk_v1.30.0.zip"
    }
  ],
  "proxy": {
    "repository": "AiVisualStoryNote/GameSaveCloudDisk",
    "base_url": "https://www.winvpet.top",
    "download_endpoint": "https://www.winvpet.top/api/gscd-release/download",
    "via": "mini-dreamer gscd-release proxy",
    "release_cache_seconds": 300,
    "chunk_bytes": 2097152,
    "mode": "stream"
  }
}
```

关键差异：`assets[].browser_download_url` 已重写为本站下载端点，客户端拿到后直接下载即走代理。元数据内存缓存 5 分钟，避免打满 GitHub 匿名 60 次/小时限额。

### 2.2 GET|HEAD /api/gscd-release/download

**参数**

| 参数 | 必填 | 说明 |
|------|------|------|
| `file` | 是 | ZIP 资产名，须匹配 `GameSaveCloudDisk_v<版本>.zip` 且真实存在于该 tag |
| `tag` | 否 | 版本号；省略则取最新 Release |

**请求头**：`Range: bytes=<start>-<end>`（可选；客户端分段下载必带）

**响应**：`206 Partial Content` + `Content-Range`、`Content-Length`、`Accept-Ranges`、ZIP 原始字节；`HEAD` 无 Range 时返回 `200` + 完整 `Content-Length`。

### 2.3 GET /api/gscd-chrome/latest （v1.1.0 新增）

线上地址：`https://www.winvpet.top/api/gscd-chrome/latest`

**参数**

| 参数 | 必填 | 说明 |
|------|------|------|
| `version` | 否 | 指定 Chrome 版本，如 `158.0.8127.107`；省略则服务端查询官方 Stable 索引 |

版本号严格匹配 `^\d+\.\d+\.\d+(\.\d+)?$`，非法输入返回 `400`，绝不拼进上游 URL。

**响应**

```json
{
  "version": "158.0.8127.107",
  "platform": "win64",
  "filename": "chrome-win64.zip",
  "size": 215816316,
  "download_url": "https://www.winvpet.top/api/gscd-chrome/download?version=158.0.8127.107",
  "proxy": {
    "base_url": "https://www.winvpet.top",
    "download_endpoint": "https://www.winvpet.top/api/gscd-chrome/download",
    "via": "mini-dreamer gscd-chrome proxy",
    "index_cache_seconds": 300,
    "chunk_bytes": 2097152,
    "mode": "stream"
  }
}
```

- `download_url` 指向本站下载端点，客户端**不再直连** `storage.googleapis.com`；
- `size` 由服务端用 HEAD / `Range: bytes=0-0` 探测上游得到，供客户端显示真实进度与做完整性校验；探测失败时返回 `0`，但**不阻断**「拿到下载地址」这件事；
- 官方 Stable 版本索引内存缓存 5 分钟，包体大小按版本缓存 5 分钟；
- 响应头 `Cache-Control: public, s-maxage=300, stale-while-revalidate=60`、`X-GSCD-Proxy: chrome-latest`。

### 2.4 GET|HEAD /api/gscd-chrome/download （v1.1.0 新增）

线上地址：`https://www.winvpet.top/api/gscd-chrome/download?version=158.0.8127.107`

**参数**

| 参数 | 必填 | 说明 |
|------|------|------|
| `version` | 否 | Chrome 版本；省略则取官方 Stable 最新版 |

**请求头**：`Range: bytes=<start>-<end>`（客户端按 `Content-Range` 循环续取必带）

**响应**：`206 Partial Content` + `Content-Range: bytes s-e/<总大小>`、`Content-Length`、`Accept-Ranges: bytes`、ZIP 原始字节；`HEAD` 无 Range 时返回 `200` + 完整 `Content-Length`；Range 越界返回 `416`。

响应头另含：`X-GSCD-Proxy: chrome-download`、`X-GSCD-Chrome-Version`、`X-GSCD-Chunk-Bytes`、`Content-Disposition: attachment; filename="chrome-win64.zip"`。

> ★ 客户端**必须按 `Content-Range` 循环续取**，不能只 `urlopen()` 一次就当整包解压——
> 默认 `stream` 模式下单次只回吐 2MB 分片。GameSaveCloudDisk v1.53.0 的
> `core/embedded_browser.py` 已实现该循环（含 `.part/.meta` 断点续传与总大小校验）。

## 3. ★ 分片设计（两组接口共用）

部署平台为 Serverless（Vercel Node 函数单次响应体约 4.5MB 上限，且有执行时长限制）。直接把 77MB 的 Release ZIP 或 200MB 的 Chrome ZIP 整包流式转发，必然被截断或超时。

本实现把**任意 Range 收敛到不超过 `chunkBytes()`（默认 2MB）的一片**：

```
客户端请求  Range: bytes=0-4194303        （4MB 段）
服务端改为  Range: bytes=0-2097151        （2MB，向上游）
上游返回    206  Content-Range: bytes 0-2097151/215816316
客户端写入 2MB → 按 Content-Range 自动续取 bytes=2097152-... → 循环直到该段完成
```

- **Release 侧**：GameSaveCloudDisk 的 8 连接分段引擎（`core/update.py`）本身按 `Content-Range` 推进写偏移，**客户端无需任何改动**即可完成整包下载、断点续传与 sha256 完整性校验。
- **Chrome 侧**：v1.53.0 起 `core/embedded_browser.py` 的单连接循环下载器按同一约定续取；`.part/.meta` 记录 `version/url/total/done`，来源不一致时自动从头重下，绝不把两个来源的字节拼接。
- 无 Range 的「整包请求」也会被强制按首片返回 206，绝不会向平台回吐整包；
- 上游若忽略 Range 返回整包，服务端只读前 `chunkBytes()` 字节并自行构造 206，兜底防超限；
- `GSCD_PROXY_MODE=redirect` 时返回 `302 Location` 到官方上游，零字节转发，仅作应急（此时客户端直连海外，国内可能失败）。

## 4. 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `GSCD_PROXY_BASE_URL` | 请求 origin | 显式指定对外基址（反向代理 / 自定义域名场景建议设为 `https://www.winvpet.top`）；**Release 与 Chrome 两组接口共用** |
| `GITHUB_TOKEN` / `GSCD_GITHUB_TOKEN` | 空 | 仅 Release 侧使用：提升 GitHub API 限额；不配置也能用（匿名 60 次/小时 + 5 分钟缓存） |
| `GSCD_PROXY_CHUNK_MB` | `2` | 单次分片大小（MB），允许 1~8；**两组接口共用**，平台限制严格时调小 |
| `GSCD_PROXY_MODE` | `stream` | `stream` 分片转发；`redirect` 仅返回 302 到上游（零字节转发，应急用）；**两组接口共用** |

> Chrome 代理**没有引入任何新环境变量**，改域名 / 分片 / 模式与 Release 代理改同一处即可。部署平台需在环境变量中配置上述值（尤其是代理被反向代理时 `GSCD_PROXY_BASE_URL`）。未配置时按请求 origin 自动推导，一般即可正常工作。

## 5. 与 GameSaveCloudDisk 的对接

客户端配置文件 `passion/app/update_config.json`（两组代理共用同一个 `base_url`）：

```json
{
  "enabled": true,
  "base_url": "https://www.winvpet.top",
  "latest_path": "/api/gscd-release/latest",
  "download_path": "/api/gscd-release/download",
  "timeout_seconds": 20,
  "fallback_to_github": true,
  "chrome_proxy_enabled": true,
  "chrome_latest_path": "/api/gscd-chrome/latest",
  "chrome_download_path": "/api/gscd-chrome/download",
  "chrome_timeout_seconds": 30,
  "chrome_fallback_direct": true
}
```

**Release 更新链路**

- 版本检查：优先 `GET {base_url}{latest_path}`，失败按 `fallback_to_github` 回退 GitHub 直连；
- 下载地址：`browser_download_url` 已是代理端点，代理端点自身即可作为可复用直链（客户端跳过 302 解析）；
- 分段下载：8 连接 × 4MB，代理自动切成 2MB 片，Range / Content-Range 全程透传；
- 完整性：沿用 Release `digest` 的 sha256 校验，代理不改变 ZIP 任何字节。

**Chrome 内置浏览器链路（v1.53.0 起）**

1. `ensure_downloaded()` 先请求 `GET {base_url}{chrome_latest_path}[?version=X.Y.Z.W]`，拿到 `version`、`download_url`、`size`、`proxy.chunk_bytes`；
2. 对 `download_url` 发 `Range: bytes=<done>-<done+chunk-1>`，按 `206` 的 `Content-Range` 逐片写入 `.download/chrome-win64.zip.part`，`.meta` 记录进度；
3. 直到 `done == size`，校验文件大小后改名为 `chrome-win64.zip` 再解压；
4. 代理查询 / 下载失败且 `chrome_fallback_direct=true` 时回退官方直连；其中「省略 `version` 导致服务端查不了 `googlechromelabs.github.io` 索引」这一常见情况，客户端会先直连官方索引取到版本号，再**带 `version` 重试一次本代理**（代理此时无需访问索引，只需探测包体大小），让 206MB 的下载仍走国内站点；只有代理彻底不可用才整体回退直连；
5. `browser/version.json` 记录 `version` / `source` / `via`（`proxy` 或 `direct`）便于排障；
6. `下载内置浏览器.bat` 与 `--download` CLI 独立运行同样生效（配置读取自包含，不依赖服务是否已启动）。

> 对接路径必须与本文 2 节保持一致：`chrome_latest_path` / `chrome_download_path` 对应 MiniDreamer 的 `PROXY_CHROME_LATEST_PATH` / `PROXY_CHROME_DOWNLOAD_PATH`，否则下载地址 404。

## 6. 安全设计

- **Release 侧**：仓库 owner/name 硬编码为 `AiVisualStoryNote/GameSaveCloudDisk`，不接受参数指定；`tag` 正则白名单（语义版本号）、`file` 正则白名单（`GameSaveCloudDisk_vX.Y.Z.zip`），拒绝路径穿越与任意文件名；上游地址只取自 GitHub Releases API 返回的 `browser_download_url`，并校验其前缀与 302 目标域名白名单。
- **Chrome 侧**（v1.1.0 新增）：
  - 版本号严格正则白名单 `^\d+\.\d+\.\d+(\.\d+)?$`，长度上限 32，非法一律 400；
  - 平台固定 `win64`、包名固定 `chrome-win64.zip`、CDN 基址硬编码为 `https://storage.googleapis.com/chrome-for-testing-public`，**不接受客户端传入任意 URL**；
  - 上游跟随重定向后校验最终响应域名白名单（`storage.googleapis.com` / `commondatastorage.googleapis.com` / `*.googleapis.com`）与 HTTPS 协议；
  - 接口不可被用作开放代理或 SSRF 跳板。

## 7. 验证命令

```bash
BASE=https://www.winvpet.top

# ---- Release 代理 ----
curl -s "$BASE/api/gscd-release/latest" | jq '.tag_name, .assets[0].browser_download_url'
curl -s "$BASE/api/gscd-release/latest?tag=v1.30.0" | jq '.tag_name'
curl -s -D - -o /dev/null -H 'Range: bytes=0-3' \
  "$BASE/api/gscd-release/download?tag=v1.30.0&file=GameSaveCloudDisk_v1.30.0.zip"
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/gscd-release/download?file=../../etc/passwd"

# ---- Chrome 代理（v1.1.0）----
# 版本查询（省略 version 取官方 Stable；也可 ?version=158.0.8127.107 指定）
curl -s "$BASE/api/gscd-chrome/latest" | jq '.version, .size, .download_url, .proxy.chunk_bytes, .proxy.mode'

# 指定版本
curl -s "$BASE/api/gscd-chrome/latest?version=158.0.8127.107" | jq '.version, .download_url'

# Range 分片（期望 206 + Content-Range: bytes 0-3/215816316）
curl -s -D - -o /dev/null -H 'Range: bytes=0-3' \
  "$BASE/api/gscd-chrome/download?version=158.0.8127.107"

# 前 4 字节应为 ZIP magic 504b0304
curl -s -r 0-3 "$BASE/api/gscd-chrome/download" | xxd

# HEAD 无 Range（期望 200 + 完整 Content-Length）
curl -s -I "$BASE/api/gscd-chrome/download?version=158.0.8127.107"

# 非法版本（期望 400）
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/gscd-chrome/latest?version=../../etc/passwd"
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/gscd-chrome/download?version=not-a-version"

# Range 越界（期望 416）
curl -s -o /dev/null -w '%{http_code}\n' -H 'Range: bytes=999999999-' \
  "$BASE/api/gscd-chrome/download?version=158.0.8127.107"
```

## 8. 故障排查

| 现象 | 可能原因 | 处理 |
|------|----------|------|
| `release/latest` 返回 502「无法连接 GitHub Releases API」 | 部署服务端无法访问 `api.github.com` | 确认平台出口网络；必要时改用 `redirect` 模式或把 Release 同步到国内对象存储 |
| `release/download` 返回 502「GitHub 下载地址返回 xxx」 | 服务端无法访问 `github.com` / 资产域名 | 同上；`GSCD_PROXY_MODE=redirect` 可让客户端直连 |
| 下载到一半失败 / 校验不过 | 平台对函数时长或响应体另有更严格限制 | 调小 `GSCD_PROXY_CHUNK_MB`（如 1），降低单次传输量 |
| 下载地址不是 `www.winvpet.top` | 反向代理下 origin 被改写 | 配置 `GSCD_PROXY_BASE_URL=https://www.winvpet.top` |
| `release/latest` 返回旧版本 | 5 分钟元数据缓存 | 等待缓存过期；或发布新版后重启实例 |
| `chrome/latest` 返回 502「无法连接 Chrome for Testing 版本索引」 | 部署服务端无法访问 `googlechromelabs.github.io` | 确认平台出口网络；客户端会按 `chrome_fallback_direct` 回退直连 |
| `chrome/latest` 的 `size` 为 0 | 上游 HEAD / `Range: bytes=0-0` 探测失败 | 不阻断下载；客户端按 `Content-Range` 的总数继续，进度显示为未知 |
| 客户端只拿到 2MB 就提示「解压失败」 | 客户端没有按 `Content-Range` 循环续取 | 使用 GameSaveCloudDisk ≥ v1.53.0；旧版直连海外，不受本代理影响 |
| Chrome 下载慢 | 单连接 2MB 分片串行 | 属 Serverless 响应体限制的必然取舍；调大 `GSCD_PROXY_CHUNK_MB`（≤8）可减少请求数 |
| 线上 404 | 代码未部署 / 部署到错误仓库 | 确认推送到 `NeumorphismProject/mini-dreamer` 并等待平台构建完成 |

## 9. 维护记录

- **v1.1.0（2026-12-09）**：新增 `/api/gscd-chrome/latest` 与 `/api/gscd-chrome/download` 及公共库 `src/lib/gscd-chrome.ts`；复用 Release 代理的 `chunkBytes` / `proxyMode` / `normalizeRange` / `ProxyError`，实现版本白名单、上游域名白名单、总大小探测、206 分片、302 应急、HEAD 200、416 越界；同步更新本文、README 代理章节与 `.env.example` 注释。对接方 GameSaveCloudDisk v1.53.0 起改走本代理下载 Chrome for Testing。
- v1.0.0（2026-12-06）：新增 `latest` / `download` 代理接口与公共库；加入 Range 分片截断、302 应急模式、签名直链缓存、白名单校验；补充本文与 README 章节、`.env.example` 变量说明。
