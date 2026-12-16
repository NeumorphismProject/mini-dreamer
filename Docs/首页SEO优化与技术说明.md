# 首页 SEO 优化与技术说明

更新日期：2026-12-16

## 优化目标

为「抽象吧应用」首页补充搜索引擎和社交平台可读取的页面信息，并提供标准的爬取入口。优化仅涉及 HTML 元数据、结构化数据和搜索引擎路由，不改变页面可见内容或交互功能。

站点主域名依据项目线上部署文档设为 `https://www.winvpet.top`。域名发生变化时，需要同步更新 [src/lib/site.ts](../src/lib/site.ts)。

## 已实现内容

### 1. 统一站点信息

[src/lib/site.ts](../src/lib/site.ts) 是站点 SEO 信息的单一来源：

- 站点名称：抽象吧应用
- 主域名：`https://www.winvpet.top`
- 首页标题：`抽象吧应用 - 桌面软件与实用工具下载`
- 首页描述：介绍 DLVPlayer 画质播放器、桌面宠物、自动剪辑和游戏增强工具。

Next.js 根布局使用 `metadataBase` 设置绝对 URL 的基准，并提供默认标题、标题模板、描述及 robots 元数据。首页使用 `title.absolute`，确保最终标题不会重复追加站点名称。

### 2. 首页标题、描述与规范链接

[src/app/(main)/page.tsx](../src/app/(main)/page.tsx) 为首页单独声明：

- `title`：简洁描述品牌和网站主题。
- `description`：概括首页实际提供的应用与工具，避免不准确的产品词和关键词堆砌。
- `alternates.canonical`：将首页规范地址设为 `https://www.winvpet.top`，帮助搜索引擎识别首选 URL。

首页保留语义化的可见主标题「抽象吧应用」。页面标题和描述属于 `<head>` 元数据，不会改变网页画面。

旧的 `keywords` 列表已移除：Google 不使用 `meta keywords` 作为网页索引或排名依据；维护过时关键词也容易造成主题与实际页面不一致。

### 3. 搜索结果预览与社交分享信息

首页补充 Open Graph 和 Twitter 元数据，包括页面类型、语言、站点名称、标题、描述和分享图像。图像使用现有 `public/logo.jpg`（522 × 542），不新增或修改网站界面资源。

根布局的 robots 元数据允许索引和跟随链接，并允许 Google 使用较大的图片预览及完整文本摘要。具体搜索摘要仍由搜索引擎根据查询和页面内容决定，不保证始终采用 `description`。

### 4. WebSite 结构化数据

首页输出 Schema.org `WebSite` JSON-LD，仅描述网站名称和网址，不添加页面上不存在的搜索框或组织信息。序列化结果会转义 `<` 字符，避免 JSON-LD 内容被误解析为 HTML。

结构化数据用于帮助搜索引擎理解站点身份；是否展示站点名称或其他搜索结果增强效果由搜索引擎决定，不作展示保证。

### 5. robots.txt

[src/app/robots.ts](../src/app/robots.ts) 由 Next.js 生成 `/robots.txt`：

- 允许通用爬虫抓取公开页面。
- 不建议爬虫抓取 `/api/` 下的接口。
- 声明 sitemap 地址 `https://www.winvpet.top/sitemap.xml`。

robots.txt 是爬取规则，不是访问控制机制，也不能单独保证 URL 从搜索索引中移除。

### 6. Sitemap

[src/app/sitemap.ts](../src/app/sitemap.ts) 由 Next.js 生成 `/sitemap.xml`，目前只列出四个公开、可索引页面：

- `/`
- `/download`
- `/shop/tools`
- `/shop/roles`

用户协议和隐私政策页面已设置为 `noindex`，因此没有放入 sitemap。开发者简历页也未列入 sitemap；但它仍由首页链接且未设置 `noindex`，搜索引擎仍可能通过链接发现它。如果不希望简历出现在搜索结果中，应另行在该页面添加 `noindex` 指令。仅从 sitemap 中省略 URL 不会阻止搜索引擎发现该页面。

## 涉及文件

- [src/lib/site.ts](../src/lib/site.ts)：站点名称、主域名、首页标题和描述。
- [src/app/layout.tsx](../src/app/layout.tsx)：全站 metadata 基础、robots 元数据。
- [src/app/(main)/page.tsx](../src/app/(main)/page.tsx)：首页专属 metadata 和 WebSite JSON-LD。
- [src/app/robots.ts](../src/app/robots.ts)：生成 robots.txt。
- [src/app/sitemap.ts](../src/app/sitemap.ts)：生成 sitemap.xml。

## 验证结果

- `pnpm run build`：生产构建通过。
- 生产环境 `/`、`/robots.txt`、`/sitemap.xml` 均返回 HTTP 200。
- 已检查首页 title、description、canonical、Open Graph、Twitter 和 JSON-LD 输出。
- 已解析 sitemap XML，确认列出的四个 URL 使用主域名，协议及隐私政策页面未被列入。

## 发布后的站长平台操作

代码只负责公开搜索引擎可读取的元数据和爬取文件。域名所有权验证、站点注册和 sitemap 提交需要由站点所有者在相应平台完成：

1. 在 Google Search Console 添加并验证 `https://www.winvpet.top`，提交 `https://www.winvpet.top/sitemap.xml`。
2. 在 Bing Webmaster Tools 验证网站并提交同一 sitemap。
3. 在百度搜索资源平台验证网站，并按平台流程提交站点或页面收录。

搜索引擎是否抓取、收录以及最终排名受站点内容、外链、抓取策略和竞争情况等因素影响，单靠元数据不能保证收录或排名。百度平台的验证需要站点所有者操作；本项目没有伪造验证 token，也没有接入站长平台账号。

## 技术参考

- [Google Search Central：标题链接](https://developers.google.com/search/docs/appearance/title-link)
- [Google Search Central：摘要与 meta description](https://developers.google.com/search/docs/appearance/snippet)
- [Google Search Central：站点名称结构化数据](https://developers.google.com/search/docs/appearance/site-names)
- [Google Search Central：构建和提交 sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap)
- [Google Search Central：robots.txt 简介](https://developers.google.com/search/docs/crawling-indexing/robots/intro)
- [Bing Webmaster Guidelines](https://www.bing.com/webmasters/help/webmaster-guidelines-30fba23a)
- [百度搜索资源平台：平台工具使用手册与网站验证](https://ziyuan.baidu.com/college/courseinfo?id=267&page=1)
