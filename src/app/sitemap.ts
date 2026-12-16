import type { MetadataRoute } from 'next';
import { siteConfig } from '@/lib/site';

const indexablePaths = ['/', '/download', '/shop/tools', '/shop/roles'];

export default function sitemap(): MetadataRoute.Sitemap {
  return indexablePaths.map((path) => ({
    url: path === '/' ? siteConfig.url : new URL(path, siteConfig.url).toString(),
  }));
}
