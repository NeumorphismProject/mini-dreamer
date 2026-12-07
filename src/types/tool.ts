export interface ToolFile {
  id: number;
  file_name: string;
  tool_type: string;
  storage_key: string;
  link?: string;
  desc?: string;
  /** 评分（0~10 分，5 星制：星数 = score / 2），缺失或异常时展示 5 颗灰星 */
  score?: number;
  /** 网盘夸克分享URL（仅用于展示，不支持作为搜索条件） */
  quark_link?: string;
  /** 网盘百度分享URL（仅用于展示，不支持作为搜索条件） */
  baidu_link?: string;
  /** 迅雷云盘分享URL（仅用于展示，不支持作为搜索条件） */
  xunlei_link?: string;
  /** 工具使用教学链接（仅用于展示，不支持作为搜索条件） */
  tec_link?: string;
  /** 工具封面图片在对象存储中的唯一识别码 */
  image_storage_key?: string;
  /** 工具封面图片下载 URL */
  image_url?: string;
  created_at: string;
  updated_at: string;
}

export interface ListToolFilesParams {
  page?: number;
  page_size?: number;
  keyword?: string;
  tool_type?: string;
  /** 评分下限过滤（score >= score_min） */
  score_min?: number;
  /** 评分上限过滤（score <= score_max） */
  score_max?: number;
}

export interface ListToolFilesResponse {
  records: ToolFile[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
  has_next: boolean;
  has_prev: boolean;
}

export interface ToolFileUrlResponse {
  storage_key: string;
  download_url: string;
  url_expire_time: string;
}