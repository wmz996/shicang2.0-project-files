// 米仓 4.2 · 文本与电子书导入
// 支持：.txt / .md / .html / .epub / .docx
// 不支持：.pdf（浏览器里没有可靠的 PDF 取文方案，会把原文件作为附件保存，提示用户）
// 说明：所有解析都在本地完成，不上传任何内容。
import { readZip } from './zip.js';

const decoder = new TextDecoder('utf-8');

export function fileKind(name, mime = '') {
  const ext = (String(name || '').match(/\.([a-z0-9]{1,8})$/i) || [])[1]?.toLowerCase() || '';
  if (['txt', 'md', 'markdown', 'text', 'csv'].includes(ext)) return 'plain';
  if (['html', 'htm', 'xhtml'].includes(ext)) return 'html';
  if (ext === 'epub') return 'epub';
  if (ext === 'docx') return 'docx';
  if (ext === 'pdf') return 'pdf';
  if (mime.startsWith('text/')) return 'plain';
  return '';
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function firstHeading(html) {
  const match = String(html || '').match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
  return match ? stripHtml(match[1]).slice(0, 120) : '';
}

/** 只识别明确章节标题；普通编号清单需满足连续编号和足够长正文才会被当成章节。 */
export function splitChapters(text) {
  const source = String(text || '');
  const explicit = /^(?:\s*)(第[零一二三四五六七八九十百千0-9]{1,6}[章节回卷篇部][^\n]{0,60}|Chapter\s+\d+[^\n]{0,60})$/gim;
  let marks = [];
  let match;
  while ((match = explicit.exec(source))) marks.push({ index: match.index, title: match[0].trim() });
  if (marks.length < 2) {
    const numeric = /^(\s*)(\d{1,4})[、.．]\s*([^\n]{0,60})$/gm;
    const candidates = [];
    while ((match = numeric.exec(source))) candidates.push({ index: match.index, number: Number(match[2]), title: match[0].trim() });
    const sequential = candidates.length >= 3 && candidates[0].number <= 2
      && candidates.every((item, i) => i === 0 || item.number === candidates[i - 1].number + 1);
    if (sequential) {
      const lengths = candidates.map((item, i) => source.slice(item.index, candidates[i + 1]?.index ?? source.length).trim().length);
      if (lengths.filter(length => length >= 80).length >= Math.ceil(lengths.length * 0.75)) {
        marks = candidates.map(({ index, title }) => ({ index, title }));
      }
    }
  }
  if (marks.length < 2) return [];
  const chapters = [];
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].index, end = i + 1 < marks.length ? marks[i + 1].index : source.length;
    const body = source.slice(start, end).trim();
    if (body.length > 20) chapters.push({ title: marks[i].title.slice(0, 120), text: body });
  }
  return chapters;
}

async function parseEpub(file) {
  const files = await readZip(file);
  const container = files.get('META-INF/container.xml');
  if (!container) throw new Error('这个 EPUB 缺少 container.xml，可能文件不完整');
  const containerText = decoder.decode(new Uint8Array(await container.arrayBuffer()));
  const opfPath = (containerText.match(/full-path="([^"]+)"/) || [])[1];
  if (!opfPath) throw new Error('EPUB 结构无法识别');
  const opfFile = files.get(opfPath);
  if (!opfFile) throw new Error('EPUB 正文清单缺失');
  const opf = decoder.decode(new Uint8Array(await opfFile.arrayBuffer()));
  const baseDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const manifest = new Map();
  const manifestDetails = new Map();
  for (const item of opf.match(/<item\b[^>]*>/gi) || []) {
    const attr = key => {
      const double = item.match(new RegExp(key + '="([^"]+)"', 'i'));
      const single = item.match(new RegExp(key + "='([^']+)'", 'i'));
      return (double || single || [])[1] || '';
    };
    const id = attr('id');
    const href = attr('href');
    if (id && href) {
      const detail = { href: decodeURIComponent(href), mediaType: attr('media-type'), properties: attr('properties') };
      manifest.set(id, detail.href);
      manifestDetails.set(id, detail);
    }
  }
  const coverMeta = (opf.match(/<meta\b[^>]*name=["']cover["'][^>]*>/i) || [])[0] || '';
  const coverId = (coverMeta.match(/content=["']([^"']+)["']/i) || [])[1] || '';
  const coverItem = manifestDetails.get(coverId)
    || [...manifestDetails.values()].find(item => String(item.properties || '').split(/\s+/).includes('cover-image'));
  let cover = null, coverName = '', coverType = '';
  if (coverItem && !/\.x?html?$/i.test(coverItem.href)) {
    const coverPath = (baseDir + coverItem.href).replace(/^\.\//, '');
    const coverEntry = files.get(coverPath) || files.get(coverItem.href);
    if (coverEntry) {
      cover = coverEntry;
      coverName = coverItem.href.split('/').pop() || 'epub-cover';
      coverType = coverItem.mediaType || coverEntry.type || 'image/jpeg';
    }
  }
  const order = [...(opf.match(/<itemref\b[^>]*>/gi) || [])]
    .map(ref => (ref.match(/idref="([^"]+)"/) || [])[1])
    .filter(Boolean);
  const chapters = [];
  const paths = order.length ? order.map(id => manifest.get(id)).filter(Boolean) : [...manifest.values()];
  for (const href of paths) {
    if (!/\.x?html?$/i.test(href)) continue;
    const path = (baseDir + href).replace(/^\.\//, '');
    const entry = files.get(path) || files.get(href);
    if (!entry) continue;
    const html = decoder.decode(new Uint8Array(await entry.arrayBuffer()));
    const heading = firstHeading(html);
    let text = stripHtml(html);
    // 标题在正文里重复出现一次，去掉更干净
    if (heading && text.startsWith(heading)) text = text.slice(heading.length).trim();
    if (text.length < 20) continue;
    chapters.push({ title: heading || `第 ${chapters.length + 1} 节`, text });
  }
  const titleMatch = opf.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
  return {
    kind: 'epub',
    title: titleMatch ? stripHtml(titleMatch[1]).slice(0, 120) : file.name.replace(/\.[^.]+$/, ''),
    chapters,
    text: chapters.map(chapter => `【${chapter.title}】\n${chapter.text}`).join('\n\n'),
    cover, coverName, coverType,
  };
}

async function parseDocx(file) {
  const files = await readZip(file);
  const doc = files.get('word/document.xml');
  if (!doc) throw new Error('这个 DOCX 里找不到正文');
  const xml = decoder.decode(new Uint8Array(await doc.arrayBuffer()));
  const text = xml
    .replace(/<w:p\b[^>]*>/gi, '\n')
    .replace(/<w:tab\/>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { kind: 'docx', title: file.name.replace(/\.[^.]+$/, ''), chapters: [], text };
}

/**
 * 读取一个文本类文件，返回 {kind, title, text, chapters, note}
 * 任何情况下都不抛异常给调用方之外的地方：读不了就带 note 返回。
 */
export async function extractText(file) {
  const kind = fileKind(file.name, file.type);
  if (!kind) throw new Error('这个格式暂时不能直接取文字');
  if (kind === 'plain') {
    const text = await file.text();
    return { kind, title: file.name.replace(/\.[^.]+$/, ''), text, chapters: splitChapters(text), note: '' };
  }
  if (kind === 'html') {
    const html = await file.text();
    const heading = firstHeading(html);
    let text = stripHtml(html);
    if (heading && text.startsWith(heading)) text = text.slice(heading.length).trim();
    return { kind, title: heading || file.name.replace(/\.[^.]+$/, ''), text, chapters: [], note: '' };
  }
  if (kind === 'epub') return { ...(await parseEpub(file)), note: '' };
  if (kind === 'docx') return { ...(await parseDocx(file)), note: '' };
  return {
    kind: 'pdf', title: file.name.replace(/\.[^.]+$/, ''), text: '', chapters: [],
    note: 'PDF 在浏览器里取不到可靠文字，已把原文件作为附件保存；正文可以在「自定义字段」里补摘要或页码。',
  };
}
