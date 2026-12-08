import type {
  ExtractedHeading,
  ExtractedImage,
  ExtractedLineFeature,
  ExtractedLink,
  ExtractedPage,
  ExtractedStat,
  Palette,
  ThemeMood,
} from './types';

const MAX_HTML_CHARS = 2 * 1024 * 1024;
const MAX_DOM_DEPTH = 128;

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'textarea']);

const BOILERPLATE_TAGS = new Set([
  'nav',
  'header',
  'footer',
  'aside',
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'template',
  'form',
]);

const BOILERPLATE_ROLES = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'search',
]);

const STOPWORDS = new Set([
  'about', 'above', 'after', 'again', 'against', 'almost', 'alone', 'along', 'already',
  'also', 'although', 'always', 'among', 'another', 'around', 'because', 'become',
  'been', 'before', 'being', 'below', 'between', 'both', 'cannot', 'could', 'doing',
  'down', 'during', 'each', 'either', 'enough', 'even', 'every', 'first', 'from',
  'further', 'have', 'having', 'here', 'hers', 'herself', 'himself', 'however', 'into',
  'itself', 'just', 'like', 'make', 'many', 'more', 'most', 'much', 'must', 'myself',
  'neither', 'never', 'only', 'other', 'others', 'otherwise', 'ours', 'ourselves',
  'over', 'same', 'several', 'should', 'since', 'some', 'such', 'than', 'that',
  'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they', 'this',
  'those', 'though', 'through', 'under', 'until', 'very', 'want', 'well', 'were',
  'what', 'when', 'where', 'whether', 'which', 'while', 'whom', 'whose', 'will',
  'with', 'within', 'without', 'would', 'your', 'yours', 'yourself', 'http', 'https',
  'html', 'page', 'site', 'home', 'menu', 'click', 'read', 'article', 'main',
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  times: '×',
  minus: '−',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  bull: '•',
  middot: '·',
};

interface DomNode {
  tag: string; // '#root' | '#text' | lowercase tag name
  attrs: Record<string, string>;
  text: string;
  children: DomNode[];
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isInteger(code) && code >= 1 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isInteger(code) && code >= 1 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    const lower = entity.toLowerCase();
    const mapped = NAMED_ENTITIES[lower];
    return mapped !== undefined ? mapped : full;
  });
}

export function normalizeSpace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

export function resolveSafeUrl(raw: string | undefined, baseUrl?: string): string | undefined {
  if (!raw) return undefined;
  // Strip ASCII control characters (including tabs/newlines inside obfuscated schemes) and trim
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned || cleaned.startsWith('#')) return undefined;
  if (
    /^\s*(?:j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t|v\s*b\s*s\s*c\s*r\s*i\s*p\s*t|d\s*a\s*t\s*a|f\s*i\s*l\s*e|b\s*l\s*o\s*b)\s*:/i.test(
      cleaned,
    )
  ) {
    return undefined;
  }

  let validBase: string | undefined;
  if (baseUrl) {
    try {
      const parsedBase = new URL(baseUrl.trim());
      if (parsedBase.protocol === 'http:' || parsedBase.protocol === 'https:') {
        validBase = parsedBase.href;
      }
    } catch {
      validBase = undefined;
    }
  }

  try {
    const parsed = validBase ? new URL(cleaned, validBase) : new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isTagNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    ch === '-' ||
    ch === '_' ||
    ch === ':'
  );
}

function parseAttributes(rawAttrs: string): { attrs: Record<string, string>; selfClosing: boolean } {
  const attrs: Record<string, string> = {};
  let s = rawAttrs.trim();
  let selfClosing = false;
  if (s.endsWith('/')) {
    selfClosing = true;
    s = s.slice(0, -1).trim();
  }

  const len = s.length;
  let i = 0;
  while (i < len) {
    while (i < len && isWhitespaceChar(s.charAt(i))) i++;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !isWhitespaceChar(s.charAt(i)) && s.charAt(i) !== '=' && s.charAt(i) !== '/') {
      i++;
    }
    const name = s.slice(nameStart, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }

    while (i < len && isWhitespaceChar(s.charAt(i))) i++;
    let value = '';
    if (i < len && s.charAt(i) === '=') {
      i++;
      while (i < len && isWhitespaceChar(s.charAt(i))) i++;
      if (i < len && (s.charAt(i) === '"' || s.charAt(i) === "'")) {
        const quote = s.charAt(i);
        i++;
        const valStart = i;
        while (i < len && s.charAt(i) !== quote) i++;
        value = s.slice(valStart, i);
        if (i < len && s.charAt(i) === quote) i++;
      } else {
        const valStart = i;
        while (i < len && !isWhitespaceChar(s.charAt(i))) i++;
        value = s.slice(valStart, i);
      }
    }

    attrs[name] = decodeHtmlEntities(value);
  }

  return { attrs, selfClosing };
}

function findTagCloseIndex(html: string, from: number): number {
  let quote: string | null = null;
  const len = html.length;
  for (let i = from; i < len; i++) {
    const ch = html.charAt(i);
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function findClosingRawTag(htmlLower: string, tag: string, from: number): number {
  const needle = `</${tag}`;
  let idx = htmlLower.indexOf(needle, from);
  while (idx !== -1) {
    const after = idx + needle.length;
    const ch = htmlLower.charAt(after);
    if (ch === '>' || isWhitespaceChar(ch) || ch === '') {
      const closeBracket = htmlLower.indexOf('>', after);
      return closeBracket === -1 ? htmlLower.length : closeBracket + 1;
    }
    idx = htmlLower.indexOf(needle, after);
  }
  return -1;
}

function buildDomTree(rawHtml: string): DomNode {
  const html = rawHtml.length > MAX_HTML_CHARS ? rawHtml.slice(0, MAX_HTML_CHARS) : rawHtml;
  const htmlLower = html.toLowerCase();
  const root: DomNode = { tag: '#root', attrs: {}, text: '', children: [] };
  const stack: DomNode[] = [root];
  const len = html.length;
  let i = 0;

  const currentParent = (): DomNode => {
    const top = stack[stack.length - 1];
    return top ?? root;
  };

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      const text = decodeHtmlEntities(html.slice(i));
      if (text) {
        currentParent().children.push({ tag: '#text', attrs: {}, text, children: [] });
      }
      break;
    }

    if (lt > i) {
      const text = decodeHtmlEntities(html.slice(i, lt));
      if (text) {
        currentParent().children.push({ tag: '#text', attrs: {}, text, children: [] });
      }
      i = lt;
    }

    // Comment <!-- ... -->
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Doctype / CDATA / Processing Instruction
    const nextCh = html.charAt(i + 1);
    if (nextCh === '!' || nextCh === '?') {
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag </...>
    if (nextCh === '/') {
      const gt = html.indexOf('>', i + 2);
      if (gt === -1) {
        i = len;
        break;
      }
      const closeTag = html.slice(i + 2, gt).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      if (closeTag) {
        for (let sIdx = stack.length - 1; sIdx >= 1; sIdx--) {
          const node = stack[sIdx];
          if (node && node.tag === closeTag) {
            stack.length = sIdx;
            break;
          }
        }
      }
      i = gt + 1;
      continue;
    }

    // Opening tag <name ...>
    let nameEnd = i + 1;
    while (nameEnd < len && isTagNameChar(html.charAt(nameEnd))) {
      nameEnd++;
    }
    const tag = html.slice(i + 1, nameEnd).toLowerCase();
    if (!tag) {
      // Stray '<' not followed by valid tag name
      currentParent().children.push({ tag: '#text', attrs: {}, text: '<', children: [] });
      i++;
      continue;
    }

    const gt = findTagCloseIndex(html, nameEnd);
    if (gt === -1) {
      i = len;
      break;
    }

    const rawAttrs = html.slice(nameEnd, gt);
    const { attrs, selfClosing } = parseAttributes(rawAttrs);
    i = gt + 1;

    if (RAW_TEXT_TAGS.has(tag)) {
      if (!selfClosing) {
        const afterClose = findClosingRawTag(htmlLower, tag, i);
        i = afterClose === -1 ? len : afterClose;
      }
      continue;
    }

    const node: DomNode = { tag, attrs, text: '', children: [] };
    currentParent().children.push(node);

    if (!selfClosing && !VOID_TAGS.has(tag) && stack.length < MAX_DOM_DEPTH) {
      stack.push(node);
    }
  }

  return root;
}

function getNodeText(node: DomNode): string {
  if (node.tag === '#text') return node.text;
  if (node.tag === 'br') return ' ';
  const parts: string[] = [];
  for (const child of node.children) {
    const t = getNodeText(child);
    if (t) parts.push(t);
  }
  return parts.join('');
}

function isBoilerplateNode(node: DomNode): boolean {
  if (BOILERPLATE_TAGS.has(node.tag)) return true;
  const role = node.attrs['role']?.toLowerCase().trim();
  if (role && BOILERPLATE_ROLES.has(role)) return true;
  const ariaHidden = node.attrs['aria-hidden']?.toLowerCase().trim();
  if (ariaHidden === 'true') return true;
  if (Object.prototype.hasOwnProperty.call(node.attrs, 'hidden')) return true;
  return false;
}

function clonePruned(node: DomNode): DomNode | null {
  if (node.tag === '#text') return node;
  if (isBoilerplateNode(node)) return null;
  const children: DomNode[] = [];
  for (const child of node.children) {
    const pruned = clonePruned(child);
    if (pruned) children.push(pruned);
  }
  return { tag: node.tag, attrs: node.attrs, text: node.text, children };
}

function walkNodes(node: DomNode, visitor: (n: DomNode) => void): void {
  visitor(node);
  for (const child of node.children) {
    walkNodes(child, visitor);
  }
}

function findFirstTag(node: DomNode, tag: string): DomNode | undefined {
  if (node.tag === tag) return node;
  for (const child of node.children) {
    const found = findFirstTag(child, tag);
    if (found) return found;
  }
  return undefined;
}

function collectByTag(node: DomNode, tag: string, out: DomNode[] = []): DomNode[] {
  if (node.tag === tag) out.push(node);
  for (const child of node.children) {
    collectByTag(child, tag, out);
  }
  return out;
}

function selectContentRoot(prunedRoot: DomNode): DomNode {
  const body = findFirstTag(prunedRoot, 'body') ?? prunedRoot;

  const articles = collectByTag(body, 'article');
  let bestArticle: DomNode | undefined;
  let bestArticleLen = 0;
  for (const art of articles) {
    const len = normalizeSpace(getNodeText(art)).length;
    if (len >= 80 && len > bestArticleLen) {
      bestArticleLen = len;
      bestArticle = art;
    }
  }
  if (bestArticle) return bestArticle;

  const mains = collectByTag(body, 'main');
  let bestMain: DomNode | undefined;
  let bestMainLen = 0;
  for (const main of mains) {
    const len = normalizeSpace(getNodeText(main)).length;
    if (len >= 80 && len > bestMainLen) {
      bestMainLen = len;
      bestMain = main;
    }
  }
  if (bestMain) return bestMain;

  return body;
}

function analyzeLineFeatures(
  rawLine: string,
  opts: { isHeading?: boolean; isBullet?: boolean } = {},
): ExtractedLineFeature {
  let indent = 0;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine.charAt(i);
    if (ch === ' ') indent += 1;
    else if (ch === '\t') indent += 2;
    else break;
  }
  const text = normalizeSpace(rawLine);
  const punctMatches = text.match(/[.,;:!?()[\]{}<>=+\-*/&|^~%@#$\\'"`]/g);
  const numMatches = text.match(/-?\d+(?:\.\d+)?/g) ?? [];
  const numbers = numMatches
    .map((n) => Number.parseFloat(n))
    .filter((n) => Number.isFinite(n));
  const hasBracesOrCode =
    /[{}();=<>]|=>|\b(?:function|const|let|var|def|class|return|import|export|if|else|for|while|switch|case)\b/.test(
      rawLine,
    );

  return {
    text,
    indent,
    length: text.length,
    punctuationCount: punctMatches ? punctMatches.length : 0,
    numberCount: numbers.length,
    hasBracesOrCode,
    isHeading: Boolean(opts.isHeading),
    isBullet: Boolean(opts.isBullet),
    isQuestion: text.endsWith('?'),
    isExclamation: text.endsWith('!'),
    numbers,
  };
}

function extractSentences(items: string[], maxCount = Number.POSITIVE_INFINITY): string[] {
  const facts: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const chunks = item
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => normalizeSpace(s))
      .filter((s) => s.length >= 12 && s.length <= 220);
    for (const chunk of chunks) {
      const key = chunk.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        facts.push(chunk);
        if (facts.length >= maxCount) return facts;
      }
    }
  }
  return facts;
}

function extractStatsFromText(text: string): ExtractedStat[] {
  const stats: ExtractedStat[] = [];
  const seen = new Set<string>();
  const regex = /([A-Za-z][A-Za-z0-9\s-]{2,24})[:=]?\s+(\$?\d+(?:[.,]\d+)?(?:\s?(?:%|x|ms|s|Hz|kHz|MHz|GHz|KB|MB|GB|TB|km|m|kg|M|B|K))?)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const label = normalizeSpace(match[1] ?? '');
    const value = normalizeSpace(match[2] ?? '');
    if (label.length < 3 || value.length === 0) continue;
    const key = `${label.toLowerCase()}:${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const numStr = value.replace(/[^0-9.-]/g, '');
    const parsedNum = numStr ? Number.parseFloat(numStr) : Number.NaN;
    stats.push({
      label,
      value,
      rawNumber: Number.isFinite(parsedNum) ? parsedNum : undefined,
    });
    if (stats.length >= 64) break;
  }
  return stats;
}

function extractKeywords(text: string, maxCount = 10): string[] {
  const counts = new Map<string, number>();
  const matches = text.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  for (const word of matches) {
    if (STOPWORDS.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxCount)
    .map(([word]) => word);
}

function parseDomain(url?: string): string {
  if (!url) return 'local.text';
  try {
    return new URL(url).hostname || 'local.text';
  } catch {
    return 'local.text';
  }
}

function cleanPageTitle(rawTitle: string): string {
  const normalized = normalizeSpace(rawTitle);
  if (normalized.length > 20) {
    const parts = normalized.split(/\s+[|\-–—]\s+/);
    const first = parts[0]?.trim();
    if (first && first.length >= 6) return first;
  }
  return normalized;
}

export function extractFromHtml(html: string, url?: string): ExtractedPage {
  const safeBaseUrl = resolveSafeUrl(url);
  const domain = parseDomain(safeBaseUrl);
  const rawTree = buildDomTree(html ?? '');

  // 1. Extract <head> / document metadata prior to stripping
  let docTitle = '';
  let ogTitle = '';
  let twitterTitle = '';
  let description = '';
  let ogDescription = '';
  let author: string | undefined;
  let ogImage: string | undefined;
  let favicon: string | undefined;
  let themeColor: string | undefined;

  const headNode = findFirstTag(rawTree, 'head') ?? rawTree;
  walkNodes(headNode, (node) => {
    if (node.tag === 'title' && !docTitle) {
      docTitle = normalizeSpace(getNodeText(node));
    } else if (node.tag === 'meta') {
      const key = (node.attrs['property'] ?? node.attrs['name'] ?? '').toLowerCase().trim();
      const rawContent = node.attrs['content'] ?? '';
      const content = normalizeSpace(rawContent);
      if (!key || !content) return;
      if (key === 'og:title' && !ogTitle) ogTitle = content;
      else if (key === 'twitter:title' && !twitterTitle) twitterTitle = content;
      else if (key === 'og:description' && !ogDescription) ogDescription = content;
      else if ((key === 'description' || key === 'twitter:description') && !description) {
        description = content;
      } else if ((key === 'og:image' || key === 'twitter:image') && !ogImage) {
        ogImage = resolveSafeUrl(rawContent, safeBaseUrl);
      } else if (key === 'theme-color' && !themeColor) {
        themeColor = content;
      } else if (key === 'author' && !author) {
        author = content;
      }
    } else if (node.tag === 'link') {
      const rel = (node.attrs['rel'] ?? '').toLowerCase();
      if (!favicon && (rel.includes('icon') || rel.includes('apple-touch-icon'))) {
        favicon = resolveSafeUrl(node.attrs['href'], safeBaseUrl);
      }
    }
  });

  // Fallback walk if meta tags were placed outside <head>
  if (!ogTitle && !ogImage) {
    walkNodes(rawTree, (node) => {
      if (node.tag === 'meta') {
        const key = (node.attrs['property'] ?? node.attrs['name'] ?? '').toLowerCase().trim();
        const rawContent = node.attrs['content'] ?? '';
        const content = normalizeSpace(rawContent);
        if (!key || !content) return;
        if (key === 'og:title' && !ogTitle) ogTitle = content;
        else if (key === 'og:description' && !ogDescription) ogDescription = content;
        else if (key === 'og:image' && !ogImage) ogImage = resolveSafeUrl(rawContent, safeBaseUrl);
      }
    });
  }

  // 2. Prune boilerplate subtrees & prioritize <article> / <main>
  const pruned = clonePruned(rawTree) ?? { tag: '#root', attrs: {}, text: '', children: [] };
  const contentRoot = selectContentRoot(pruned);

  const headings: ExtractedHeading[] = [];
  const headingSeen = new Set<string>();
  const paragraphs: string[] = [];
  const bullets: string[] = [];
  const links: ExtractedLink[] = [];
  const linkSeen = new Set<string>();
  const images: ExtractedImage[] = [];
  const imageSeen = new Set<string>();
  const lines: ExtractedLineFeature[] = [];

  walkNodes(contentRoot, (node) => {
    if (node.tag === 'h1' || node.tag === 'h2' || node.tag === 'h3' || node.tag === 'h4') {
      const text = normalizeSpace(getNodeText(node));
      if (text.length >= 2 && !headingSeen.has(text.toLowerCase())) {
        headingSeen.add(text.toLowerCase());
        const level = Number.parseInt(node.tag.slice(1), 10);
        headings.push({ level: Number.isFinite(level) ? level : 2, text });
        lines.push(analyzeLineFeatures(text, { isHeading: true }));
      }
    } else if (node.tag === 'pre') {
      const rawPre = getNodeText(node);
      for (const rawLine of rawPre.split(/\r?\n/)) {
        if (rawLine.trim().length > 0) {
          const feat = analyzeLineFeatures(rawLine);
          lines.push(feat);
          paragraphs.push(feat.text);
        }
      }
    } else if (node.tag === 'p') {
      const text = normalizeSpace(getNodeText(node));
      if (text.length >= 12) {
        paragraphs.push(text);
        const sentences = text
          .split(/(?<=[.!?])\s+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 4);
        if (sentences.length > 0) {
          for (const s of sentences) {
            lines.push(analyzeLineFeatures(s));
          }
        } else {
          lines.push(analyzeLineFeatures(text));
        }
      }
    } else if (node.tag === 'li') {
      const text = normalizeSpace(getNodeText(node));
      if (text.length >= 4) {
        bullets.push(text);
        lines.push(analyzeLineFeatures(text, { isBullet: true }));
      }
    } else if (node.tag === 'a') {
      const href = resolveSafeUrl(node.attrs['href'], safeBaseUrl);
      const text = normalizeSpace(getNodeText(node));
      if (href && text.length >= 2 && !linkSeen.has(href) && links.length < 64) {
        linkSeen.add(href);
        links.push({ text, href });
      }
    } else if (node.tag === 'img') {
      const src = resolveSafeUrl(node.attrs['src'] ?? node.attrs['data-src'], safeBaseUrl);
      const alt = normalizeSpace(node.attrs['alt'] ?? '');
      if (src && !imageSeen.has(src) && images.length < 24) {
        imageSeen.add(src);
        images.push({ src, alt });
      }
    }
  });

  const rootText = normalizeSpace(getNodeText(contentRoot));
  if (paragraphs.length === 0 && bullets.length === 0 && rootText.length > 0) {
    const chunks = rootText
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 8);
    if (chunks.length > 0) {
      paragraphs.push(...chunks);
      for (const chunk of chunks) {
        lines.push(analyzeLineFeatures(chunk));
      }
    } else {
      const fallbackText = rootText.slice(0, 400);
      paragraphs.push(fallbackText);
      lines.push(analyzeLineFeatures(fallbackText));
    }
  }

  const firstH1 = headings.find((h) => h.level === 1)?.text ?? headings[0]?.text ?? '';
  const resolvedTitle =
    ogTitle ||
    twitterTitle ||
    (docTitle ? cleanPageTitle(docTitle) : '') ||
    firstH1 ||
    (domain !== 'local.text' ? domain : 'Untitled Page');

  const resolvedDescription =
    ogDescription || description || paragraphs[0]?.slice(0, 220) || resolvedTitle;

  const combinedText = [resolvedTitle, resolvedDescription, ...paragraphs, ...bullets].join(' ');
  const facts = extractSentences([...paragraphs, ...bullets]);
  const stats = extractStatsFromText([resolvedDescription, ...paragraphs, ...bullets].join(' '));
  const keywords = extractKeywords(combinedText, 24);

  if (!ogImage && images[0]) {
    ogImage = images[0].src;
  }

  return {
    url: safeBaseUrl ?? '',
    domain,
    title: resolvedTitle,
    description: resolvedDescription,
    author,
    ogImage,
    favicon,
    themeColor,
    headings,
    paragraphs,
    bullets,
    facts,
    stats,
    links,
    images,
    keywords,
    lines,
    rawText: rootText || resolvedDescription,
    sourceKind: 'html',
  };
}

export function extractFromText(text: string, title?: string, url?: string): ExtractedPage {
  const safeBaseUrl = resolveSafeUrl(url);
  const domain = parseDomain(safeBaseUrl);
  const raw = (text ?? '').trim();
  const rawLines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);

  const headings: ExtractedHeading[] = [];
  const paragraphs: string[] = [];
  const bullets: string[] = [];
  const lines: ExtractedLineFeature[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    const mdHeading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (mdHeading) {
      const level = (mdHeading[1] ?? '#').length;
      const headingText = normalizeSpace(mdHeading[2] ?? '');
      if (headingText) {
        headings.push({ level, text: headingText });
        lines.push(analyzeLineFeatures(rawLine.replace(/^\s*#{1,4}\s+/, (m) => m.replace(/#/g, ' ')), { isHeading: true }));
      }
      continue;
    }
    const bulletMatch = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (bulletMatch) {
      const bulletText = normalizeSpace(bulletMatch[1] ?? '');
      if (bulletText.length >= 2) {
        bullets.push(bulletText);
        lines.push(analyzeLineFeatures(rawLine, { isBullet: true }));
      }
      continue;
    }
    const cleaned = normalizeSpace(trimmed);
    if (cleaned.length >= 2) {
      paragraphs.push(cleaned);
      // Split multi-sentence prose lines into individual sentence pattern elements,
      // while keeping code/single-sentence lines intact with their indentation.
      const subSentences = cleaned.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length >= 4);
      if (subSentences.length > 1 && !/[{}();=<>]/.test(trimmed)) {
        for (const sub of subSentences) {
          lines.push(analyzeLineFeatures(sub));
        }
      } else {
        lines.push(analyzeLineFeatures(rawLine));
      }
    }
  }

  if (paragraphs.length === 0 && bullets.length === 0 && raw.length > 0) {
    const fallback = normalizeSpace(raw).slice(0, 600);
    paragraphs.push(fallback);
    if (lines.length === 0) {
      lines.push(analyzeLineFeatures(fallback));
    }
  }

  const firstHeading = headings[0]?.text;
  const firstSentence = normalizeSpace(raw).split(/(?<=[.!?])\s+/)[0] ?? '';
  const resolvedTitle =
    normalizeSpace(title ?? '') ||
    firstHeading ||
    (firstSentence.length > 0 && firstSentence.length <= 72
      ? firstSentence.replace(/[.!?]+$/, '')
      : firstSentence.slice(0, 64)) ||
    'Play++ Snippet';

  const resolvedDescription = paragraphs[0]?.slice(0, 220) || bullets[0] || resolvedTitle;
  const facts = extractSentences([...paragraphs, ...bullets, raw]);
  if (facts.length === 0 && raw.length > 0) {
    facts.push(normalizeSpace(raw).slice(0, 140));
  }
  const combinedText = [resolvedTitle, ...paragraphs, ...bullets, raw].join(' ');
  const stats = extractStatsFromText(combinedText);
  const keywords = extractKeywords(combinedText, 24);

  return {
    url: safeBaseUrl ?? '',
    domain,
    title: resolvedTitle,
    description: resolvedDescription,
    headings,
    paragraphs,
    bullets,
    facts,
    stats,
    links: [],
    images: [],
    keywords,
    lines,
    rawText: normalizeSpace(raw),
    sourceKind: 'text',
  };
}

function parseHexColor(hex?: string): [number, number, number] | null {
  if (!hex) return null;
  const clean = hex.trim();
  const shortMatch = clean.match(/^#([0-9a-fA-F]{3})$/);
  if (shortMatch) {
    const h = shortMatch[1] ?? '';
    return [
      Number.parseInt((h.charAt(0) + h.charAt(0)), 16),
      Number.parseInt((h.charAt(1) + h.charAt(1)), 16),
      Number.parseInt((h.charAt(2) + h.charAt(2)), 16),
    ];
  }
  const longMatch = clean.match(/^#([0-9a-fA-F]{6})$/);
  if (longMatch) {
    const h = longMatch[1] ?? '';
    return [
      Number.parseInt(h.slice(0, 2), 16),
      Number.parseInt(h.slice(2, 4), 16),
      Number.parseInt(h.slice(4, 6), 16),
    ];
  }
  return null;
}

function relativeLuminance(rgb: [number, number, number]): number {
  const toLinear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
}

function contrastRatio(hexA: string, hexB: string): number {
  const a = parseHexColor(hexA);
  const b = parseHexColor(hexB);
  if (!a || !b) return 0;
  const lumA = relativeLuminance(a);
  const lumB = relativeLuminance(b);
  const bright = Math.max(lumA, lumB);
  const dark = Math.min(lumA, lumB);
  return (bright + 0.05) / (dark + 0.05);
}

const MOOD_PALETTES: Record<ThemeMood, { palette: Palette; bpm: number }> = {
  cyber: {
    palette: {
      primary: '#22d3ee',
      secondary: '#a855f7',
      accent: '#facc15',
      bg: '#090d1a',
      surface: '#131b33',
      text: '#f8fafc',
      hazard: '#fb7185',
    },
    bpm: 124,
  },
  nature: {
    palette: {
      primary: '#34d399',
      secondary: '#38bdf8',
      accent: '#fbbf24',
      bg: '#081c15',
      surface: '#123125',
      text: '#ecfdf5',
      hazard: '#f97316',
    },
    bpm: 104,
  },
  retro: {
    palette: {
      primary: '#ff4ecd',
      secondary: '#00f5d4',
      accent: '#fee440',
      bg: '#160b29',
      surface: '#261447',
      text: '#fff8ff',
      hazard: '#ff3b5c',
    },
    bpm: 128,
  },
  editorial: {
    palette: {
      primary: '#60a5fa',
      secondary: '#f59e0b',
      accent: '#34d399',
      bg: '#0f172a',
      surface: '#1e293b',
      text: '#f1f5f9',
      hazard: '#ef4444',
    },
    bpm: 110,
  },
  space: {
    palette: {
      primary: '#818cf8',
      secondary: '#38bdf8',
      accent: '#fde047',
      bg: '#050816',
      surface: '#111936',
      text: '#f8fafc',
      hazard: '#f43f5e',
    },
    bpm: 112,
  },
};

export function deriveTheme(page: ExtractedPage): { mood: ThemeMood; palette: Palette; bpm: number } {
  const corpus = [
    page.title,
    page.description,
    page.domain,
    ...page.keywords,
    ...page.headings.map((h) => h.text),
  ]
    .join(' ')
    .toLowerCase();

  const scores: Record<ThemeMood, number> = {
    cyber: 0,
    nature: 0,
    retro: 0,
    editorial: 1, // mild baseline
    space: 0,
  };

  const bump = (mood: ThemeMood, words: string[]) => {
    for (const w of words) {
      if (corpus.includes(w)) scores[mood] += 2;
    }
  };

  bump('space', ['space', 'orbit', 'planet', 'star', 'galaxy', 'cosmos', 'nasa', 'rocket', 'wave', 'quantum', 'physics']);
  bump('nature', ['forest', 'climate', 'ocean', 'eco', 'biology', 'earth', 'plant', 'species', 'carbon', 'green', 'water']);
  bump('cyber', ['neural', 'cyber', 'crypto', 'code', 'api', 'software', 'compiler', 'algorithm', 'network', 'ai', 'model']);
  bump('retro', ['arcade', 'pixel', 'retro', 'synth', 'rhythm', 'beat', 'music', 'game', '8-bit', 'packet']);
  bump('editorial', ['history', 'essay', 'report', 'economy', 'policy', 'design', 'architecture', 'research']);

  let bestMood: ThemeMood = 'editorial';
  let bestScore = -1;
  for (const mood of ['cyber', 'nature', 'retro', 'space', 'editorial'] as const) {
    if (scores[mood] > bestScore) {
      bestScore = scores[mood];
      bestMood = mood;
    }
  }

  const base = MOOD_PALETTES[bestMood];
  const palette: Palette = { ...base.palette };

  if (page.themeColor && contrastRatio(page.themeColor, palette.bg) >= 3.5) {
    palette.accent = page.themeColor.trim();
  }

  return {
    mood: bestMood,
    palette,
    bpm: base.bpm,
  };
}
