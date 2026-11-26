import { iconNames } from './icons.ts';
import type { CustomEmoji } from '../types.ts';

type EmojiTuple = [emoji: string, name: string, keywords: string, group: string, englishName?: string];

export type EmojiEntry = {
  emoji: string;
  name: string;
  keywords: string;
  group: string;
  searchText: string;
  searchName: string;
  searchValue: string;
  searchAlias: string;
};

export type SymbolEntry = {
  name: string;
  keywords: string;
  searchText: string;
  searchName: string;
  searchValue: string;
  searchAlias: string;
};

// Unicode Emoji 17.0 + CLDR 48 annotations; lazily loaded, no runtime network requests.
export const emojiGroups: Record<string, string> = {
  'Smileys & Emotion': '表情与情感',
  'People & Body': '人物与手势',
  'Animals & Nature': '动物与自然',
  'Food & Drink': '食物与饮料',
  'Travel & Places': '旅行与地点',
  Activities: '活动',
  Objects: '物品',
  Symbols: '符号',
  Flags: '旗帜',
};
function normalize(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\uFE0F/g, '')
    .replace(/[_:\-]+/g, ' ')
    .trim();
}
const keywords: Record<string, string> = {
  Book: '书 读书 阅读 知识 笔记',
  Notebook: '笔记本 日记',
  File: '文件 文档 页面',
  Folder: '文件夹 目录',
  Calendar: '日历 日期 计划 日程',
  Clock: '时间 时钟',
  Alarm: '闹钟 提醒',
  Timer: '计时器 时间',
  Check: '完成 勾选 对勾 待办',
  List: '列表 清单 任务',
  Clipboard: '剪贴板 清单 任务',
  Square: '方形',
  Circle: '圆形',
  Star: '星星 收藏',
  Heart: '心 喜爱',
  Smile: '微笑 表情',
  Laugh: '笑 表情',
  Frown: '难过 表情',
  Lightbulb: '灯泡 想法 灵感 提示',
  Rocket: '火箭 启动 项目',
  Briefcase: '公文包 工作',
  Target: '目标',
  House: '房子 主页 家',
  Building: '建筑 公司 办公',
  Landmark: '建筑 地标 银行',
  Store: '商店',
  Chart: '图表 统计 数据',
  Database: '数据库 数据',
  Table: '表格 数据',
  Layout: '布局',
  Kanban: '看板',
  Graduation: '毕业 学习 教育',
  School: '学校 学习',
  University: '大学',
  Pencil: '铅笔 编辑 写作',
  Pen: '笔 写作',
  Image: '图片 照片',
  Camera: '相机 拍照',
  Video: '视频 电影',
  Film: '电影 胶片',
  Music: '音乐',
  Headphones: '耳机 音乐',
  Palette: '调色板 颜色 设计',
  Paint: '绘画 画笔',
  Brush: '画笔',
  Sparkles: '闪亮 星光 灵感',
  Settings: '设置 齿轮',
  Wrench: '工具 扳手',
  Hammer: '工具 锤子',
  Code: '代码 编程',
  Terminal: '终端 命令',
  Cpu: '芯片 处理器',
  Laptop: '笔记本 电脑',
  Monitor: '显示器 电脑',
  Smartphone: '手机',
  Keyboard: '键盘',
  Globe: '地球 网络 世界',
  Earth: '地球 世界',
  Map: '地图 地点',
  Compass: '指南针 方向',
  Plane: '飞机 旅行',
  Train: '火车 旅行',
  Car: '汽车 出行',
  Bike: '自行车 骑行',
  Ship: '船 旅行',
  Mountain: '山',
  Tent: '帐篷 露营',
  Sun: '太阳 晴天',
  Moon: '月亮 夜晚',
  Cloud: '云 天气',
  Snow: '雪 天气',
  Flame: '火 热门',
  Droplet: '水',
  Tree: '树 森林 自然',
  Leaf: '叶子 自然',
  Flower: '花 自然',
  Sprout: '发芽 植物',
  Cat: '猫 动物',
  Dog: '狗 动物',
  Bird: '鸟 动物',
  Fish: '鱼 动物',
  Bug: '虫 动物',
  Rabbit: '兔 动物',
  Turtle: '乌龟 动物',
  Paw: '宠物 动物',
  Coffee: '咖啡 饮料',
  Cup: '杯子 饮料',
  Wine: '酒 饮料',
  Utensils: '餐具 食物',
  Pizza: '披萨 食物',
  Apple: '苹果 食物',
  Cake: '蛋糕 生日',
  Cookie: '饼干 食物',
  Cherry: '樱桃 食物',
  Gift: '礼物',
  Party: '聚会 庆祝',
  Game: '游戏',
  Dumbbell: '哑铃 运动 健身',
  Trophy: '奖杯 成就',
  Medal: '奖牌 成就',
  Flag: '旗帜 标记',
  Pin: '图钉 标记',
  Bookmark: '书签 收藏',
  Tag: '标签',
  Hash: '标签 井号',
  Link: '链接',
  Search: '搜索 查找',
  Bell: '通知 铃铛 提醒',
  Message: '消息 评论 对话',
  Mail: '邮件 信封',
  Send: '发送',
  User: '用户 人员',
  Contact: '联系人',
  Hand: '手 手势',
  Shield: '盾牌 安全',
  Lock: '锁 安全',
  Key: '钥匙',
  Eye: '眼睛 查看',
  Trash: '删除 回收站',
  Archive: '归档 存档',
  Download: '下载',
  Upload: '上传',
  Copy: '复制',
  Save: '保存',
  Plus: '添加 新建',
  Minus: '减去',
  X: '关闭',
  Arrow: '箭头 方向',
  Chevron: '箭头 折叠',
  Move: '移动',
  Grip: '拖动',
  Refresh: '刷新',
  Rotate: '旋转 撤销',
  Dollar: '美元 钱 财务',
  Wallet: '钱包 财务',
  Banknote: '钞票 钱 财务',
  CreditCard: '信用卡 财务',
};
const translations = Object.entries(keywords);

function buildSymbols(iconKeywords: Record<string, string>): SymbolEntry[] {
  return iconNames.map((name) => {
    const kw =
      name.replace(/([a-z0-9])([A-Z])/g, '$1 $2') +
      ' ' +
      iconKeywords[name] +
      ' ' +
      translations
        .filter(([prefix]) => name.includes(prefix))
        .map(([, value]) => value)
        .join(' ');
    return {
      name,
      keywords: kw,
      searchText: normalize(`${name} ${kw}`),
      searchName: normalize(name),
      searchValue: normalize(name),
      searchAlias: normalize(name.replace(/([a-z0-9])([A-Z])/g, '$1 $2')),
    };
  });
}

let emojisCache: EmojiEntry[] | null = null;
let groupedEmojisCache: Map<string, EmojiEntry[]> | null = null;
let emojisPromise: Promise<EmojiEntry[]> | null = null;

export function hasLoadedEmojis(): boolean {
  return emojisCache !== null;
}

export function loadEmojis(): Promise<EmojiEntry[]> {
  if (emojisCache) return Promise.resolve(emojisCache);
  if (!emojisPromise) {
    emojisPromise = import('./emojis.json').then(({ default: emojiData }) => {
      emojisCache = (emojiData as EmojiTuple[]).map(([emoji, name, kw, group, englishName]) => ({
        emoji,
        name,
        keywords: kw,
        group,
        searchText: normalize(`${emoji} ${name} ${kw}`),
        searchName: normalize(name),
        searchValue: normalize(emoji),
        searchAlias: normalize(englishName || ''),
      }));
      groupedEmojisCache = new Map(
        Object.keys(emojiGroups).map((group) => [group, emojisCache!.filter((item) => item.group === group)]),
      );
      return emojisCache;
    });
  }
  return emojisPromise;
}

let symbolsCache: SymbolEntry[] | null = null;
let symbolsPromise: Promise<SymbolEntry[]> | null = null;

export function hasLoadedSymbols(): boolean {
  return symbolsCache !== null;
}

export function loadSymbols(): Promise<SymbolEntry[]> {
  if (symbolsCache) return Promise.resolve(symbolsCache);
  if (!symbolsPromise) {
    symbolsPromise = import('./iconKeywords.json').then(({ default: iconKeywords }) => {
      symbolsCache = buildSymbols(iconKeywords as Record<string, string>);
      return symbolsCache;
    });
  }
  return symbolsPromise;
}

function search<
  T extends { searchText: string; searchName: string; searchValue: string; searchAlias: string },
>(items: T[], query: string) {
  const normalized = normalize(query);
  if (!normalized) return items;
  const words = normalized.split(/\s+/);
  const exact: T[] = [],
    matches: T[] = [];
  for (const item of items) {
    if (!words.every((word) => item.searchText.includes(word))) continue;
    (item.searchValue === normalized || item.searchName === normalized || item.searchAlias === normalized
      ? exact
      : matches
    ).push(item);
  }
  return exact.concat(matches);
}

export function searchEmojis(query: string, group = ''): EmojiEntry[] {
  if (!emojisCache) return [];
  return search(group ? groupedEmojisCache?.get(group) || [] : emojisCache, query);
}

export async function searchEmojisAsync(query: string, group = ''): Promise<EmojiEntry[]> {
  await loadEmojis();
  return searchEmojis(query, group);
}

export function searchSymbols(query: string): SymbolEntry[] {
  if (!symbolsCache) return [];
  return search(symbolsCache, query);
}

export async function searchSymbolsAsync(query: string): Promise<SymbolEntry[]> {
  await loadSymbols();
  return searchSymbols(query);
}
export function searchCustomEmojis(items: CustomEmoji[], query: string) {
  return items.filter((item) => matchesIcon(query, item.name, item.keywords || ''));
}
// Retained for consumers that search arbitrary text rather than a catalog.
export function matchesIcon(query: string, ...text: string[]) {
  const value = normalize(text.join(' '));
  return normalize(query)
    .split(/\s+/)
    .every((word) => value.includes(word));
}
