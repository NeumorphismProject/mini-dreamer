# GameSaveCloudDisk Release 代理接口说明

- **版本**：v1.0.0
- **日期**：2026-12-06
- **所属项目**：mini-dreamer（`https://www.winvpet.top` 部署的官网项目）
- **对接方**：GameSaveCloudDisk 应用自动更新功能

## 1. 背景与目标

GameSaveCloudDisk 的自动更新原本直连 `api.github.com` 查询版本、直连 `github.com` 下载 Release ZIP。国内网络下下载链路经常不通，导致「发现新版本但更新包下载失败」。

本接口部署在 `https://www.winvpet.top`（国内可访问），代客户端访问 GitHub：

```
GameSaveCloudDisk 客户端  ──HTTPS──>  www.winvpet.top  ──HTTPS──>  GitHub Releases
   （只连国内站点）                  （代理服务端）        （海外上游）
```

`simple_saas` 仓库中的同名接口为误加，本项目（mini-dreamer）才是线上实际部署的仓库。

## 2. 接口清单

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/gscd-release/latest` | 查询最新（或指定版本）Release 元数据，返回已重写为本站的下载地址 |
| GET / HEAD | `/api/gscd-release/download` | 代理下载 ZIP，透传 Range，返回 206 分片 |

两个路由均为**纯新增**，不修改任何现有业务代码，位于：

```
src/app/api/gscd-release/latest/route.ts
src/app/api/gscd-release/download/route.ts
src/lib/gscd-release.ts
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

## 3. ★ 分片设计（为什么必须这样做）

部署平台为 Serverless（Vercel Node 函数单次响应体约 4.5MB 上限，且有执行时长限制）。直接把 77MB 的 ZIP 整包流式转发必然被截断或超时，这正是「代理接口存在但下载仍失败」的隐藏原因之一。

本实现把**任意 Range 收敛到不超过 `chunkBytes()`（默认 2MB）的一片**：

```
客户端请求  Range: bytes=0-4194303        （4MB 段）
服务端改为  Range: bytes=0-2097151        （2MB，向上游）
上游返回    206  Content-Range: bytes 0-2097151/80664047
客户端写入 2MB → 按 Content-Range 自动续取 bytes=2097152-... → 循环直到该段完成
```

GameSaveCloudDisk 的 8 连接分段引擎（`passion/app/core/update.py`）本身按 `Content-Range` 推进写偏移，因此**客户端无需任何改动**即可完成整包下载、断点续传与 sha256 完整性校验。额外收益：

- 无 Range 的「整包请求」也会被强制按首片返回 206，绝不会向平台回吐 77MB；
- 上游若忽略 Range 返回整包，服务端只读前 2MB 并自行构造 206，兜底防超限；
- 单次响应小，函数耗时短，8 连接并发可稳定跑满。

## 4. 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `GSCD_PROXY_BASE_URL` | 请求 origin | 显式指定对外基址（反向代理 / 自定义域名场景建议设为 `https://www.winvpet.top`） |
| `GITHUB_TOKEN` / `GSCD_GITHUB_TOKEN` | 空 | 可选，提升 GitHub API 限额；不配置也能用（匿名 60 次/小时 + 5 分钟缓存） |
| `GSCD_PROXY_CHUNK_MB` | `2` | 单次分片大小（MB），允许 1~8；平台限制严格时调小 |
| `GSCD_PROXY_MODE` | `stream` | `stream` 分片转发；`redirect` 仅返回 302 到 GitHub 地址（零字节转发，应急用） |

> 部署平台需在环境变量中配置上述值（尤其是代理被反向代理时 `GSCD_PROXY_BASE_URL`）。未配置时按请求 origin 自动推导，一般即可正常工作。

## 5. 与 GameSaveCloudDisk 的对接

客户端配置文件 `passion/app/update_config.json`：

```json
{
  "enabled": true,
  "base_url": "https://www.winvpet.top",
  "latest_path": "/api/gscd-release/latest",
  "download_path": "/api/gscd-release/download",
  "timeout_seconds": 20,
  "fallback_to_github": true
}
```

- 版本检查：优先 `GET {base_url}{latest_path}`，失败按 `fallback_to_github` 回退 GitHub 直连；
- 下载地址：`browser_download_url` 已是代理端点，代理端点自身即可作为可复用直链（客户端跳过 302 解析）；
- 分段下载：8 连接 × 4MB，代理自动切成 2MB 片，Range / Content-Range 全程透传；
- 完整性：沿用 Release `digest` 的 sha256 校验，代理不改变 ZIP 任何字节。

## 6. 安全设计

- 仓库 owner/name 硬编码为 `AiVisualStoryNote/GameSaveCloudDisk`，不接受参数指定；
- `tag` 正则白名单（语义版本号）、`file` 正则白名单（`GameSaveCloudDisk_vX.Y.Z.zip`），拒绝路径穿越与任意文件名；
- 上游地址只取自 GitHub Releases API 返回的 `browser_download_url`，并校验其前缀与 302 目标域名白名单（`github.com` / `release-assets.githubusercontent.com` / `objects.githubusercontent.com`）；
- 不接受客户端传入任意 URL，接口不可被用作开放代理或 SSRF 跳板。

## 7. 验证命令

```bash
BASE=https://www.winvpet.top

# 版本查询
curl -s "$BASE/api/gscd-release/latest" | jq '.tag_name, .assets[0].browser_download_url'

# 指定版本
curl -s "$BASE/api/gscd-release/latest?tag=v1.30.0" | jq '.tag_name'

# Range 分片（期望 206 + Content-Range）
curl -s -D - -o /dev/null -H 'Range: bytes=0-3' \
  "$BASE/api/gscd-release/download?tag=v1.30.0&file=GameSaveCloudDisk_v1.30.0.zip"

# 前 4 字节应为 ZIP magic 504b0304
curl -s -r 0-3 "$BASE/api/gscd-release/download" | xxd

# 非法参数（期望 400）
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/gscd-release/download?file=../../etc/passwd"
```

## 8. 故障排查

| 现象 | 可能原因 | 处理 |
|------|----------|------|
| `latest` 返回 502「无法连接 GitHub Releases API」 | 部署服务端无法访问 `api.github.com` | 确认平台出口网络；必要时改用 `redirect` 模式或把 Release 同步到国内对象存储 |
| `download` 返回 502「GitHub 下载地址返回 xxx」 | 服务端无法访问 `github.com` / 资产域名 | 同上；`GSCD_PROXY_MODE=redirect` 可让客户端直连 |
| 下载到一半失败 / 校验不过 | 平台对函数时长或响应体另有更严格限制 | 调小 `GSCD_PROXY_CHUNK_MB`（如 1），降低单次传输量 |
| 下载地址不是 `www.winvpet.top` | 反向代理下 origin 被改写 | 配置 `GSCD_PROXY_BASE_URL=https://www.winvpet.top` |
| `latest` 返回旧版本 | 5 分钟元数据缓存 | 等待缓存过期；或发布新版后重启实例 |
| 线上 404 | 代码未部署 / 部署到错误仓库 | 确认推送到 `NeumorphismProject/mini-dreamer` 并等待平台构建完成 |

## 9. 维护记录

- v1.0.0（2026-12-06）：新增 `latest` / `download` 代理接口与公共库；加入 Range 分片截断、302 应急模式、签名直链缓存、白名单校验；补充本文与 README 章节、`.env.example` 变量说明。
