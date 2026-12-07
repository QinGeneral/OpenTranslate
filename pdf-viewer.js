import * as pdfjsLib from './vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdf.worker.min.mjs');

const $ = (id) => document.getElementById(id);

let settings = null;
let detectedLocal = null;
let pdfDoc = null;
let docName = 'document.pdf';
let pages = [];
let io = null;
let zoom = 1.0;
let layoutMode = 'overlay'; // overlay（原版对照） | single（原版译文） | list（双语段落）
let displayMode = 'bilingual'; // bilingual | translation（list 模式使用）
let docGen = 0;
const docUsage = { prompt: 0, completion: 0, cost: 0, cacheHits: 0, requests: 0, unpricedRequests: 0 };

const TARGET_PATTERNS = {
  'zh-CN': /[\u3400-\u9fff\uf900-\ufaff]/gu,
  'zh-TW': /[\u3400-\u9fff\uf900-\ufaff]/gu,
  ja: /[\u3040-\u30ff]/gu,
  ko: /[\uac00-\ud7af\u1100-\u11ff]/gu,
  en: /[A-Za-z]/g,
};

// ---------------- 文本与原版坐标段落提取（支持双栏论文 & 表格分列） ----------------
const countMatch = (s, re) => (s.match(re) || []).length;

function shouldTranslateText(text) {
  if (!text || text.length < 2) return false;
  if (/^[\s\d\-–—./(),[\]%+×÷=<>≤≥≈±∑∏∫√∞α-ωΑ-Ω]+$/.test(text)) return false;
  const letters = countMatch(text, /\p{L}/gu);
  if (letters < 2) return false;
  // 短数学符号串（如 "x_i + y_i = z"）保持原样不遮挡公式
  const words = text.match(/[A-Za-z]{2,}/g) || [];
  if (words.length === 0 && countMatch(text, /[\u3400-\u9fff]/gu) === 0) return false;
  // 常见单行数学公式（含 = 且几乎全是符号/函数调用，如 Attention(Q, K, V) = softmax(QK / d) V）保持原版不覆盖
  if (/=/.test(text) && /[()[\]∑∏∫√/]/.test(text) && (text.match(/[a-z]{4,}/g) || []).length <= 2) return false;
  if (/^(https?:\/\/|www\.|doi:|arXiv:)\S+$/i.test(text)) return false;
  const re = TARGET_PATTERNS[settings.targetLang] || TARGET_PATTERNS['zh-CN'];
  if (countMatch(text, re) / letters > 0.5) return false;
  return true;
}

function groupLinesFromItems(items) {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rawLines = [];
  for (const it of sorted) {
    let line = null;
    for (let i = rawLines.length - 1; i >= Math.max(0, rawLines.length - 4); i--) {
      const tol = Math.max(rawLines[i].fontSize, it.fontSize) * 0.48;
      if (Math.abs(rawLines[i].y - it.y) <= tol) {
        line = rawLines[i];
        break;
      }
    }
    if (!line) {
      line = { y: it.y, fontSize: it.fontSize, items: [it] };
      rawLines.push(line);
    } else {
      line.items.push(it);
      line.fontSize = Math.max(line.fontSize, it.fontSize);
    }
  }
  rawLines.sort((a, b) => b.y - a.y);

  const out = [];
  for (const line of rawLines) {
    line.items.sort((a, b) => a.x - b.x);
    // 同一行中若水平间距极大（如表格列、左右页眉），拆成独立片段避免涂抹中间空白或边框
    const segs = [[]];
    for (const it of line.items) {
      const curSeg = segs[segs.length - 1];
      if (curSeg.length) {
        const prev = curSeg[curSeg.length - 1];
        const gap = it.x - (prev.x + prev.w);
        if (gap > Math.max(prev.fontSize, it.fontSize) * 3.0) {
          segs.push([it]);
          continue;
        }
      }
      curSeg.push(it);
    }

    for (const seg of segs) {
      let text = '';
      let prev = null;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let boldChars = 0;
      let totalChars = 0;
      let fontSum = 0;
      for (const it of seg) {
        minX = Math.min(minX, it.x);
        maxX = Math.max(maxX, it.x + it.w);
        // tx[5] 为基线，向下扩展 0.24em 覆盖降部 (g/p/y)，向上扩展 0.96em 覆盖升部
        minY = Math.min(minY, it.y - it.fontSize * 0.24);
        maxY = Math.max(maxY, it.y + it.fontSize * 0.96);
        const len = it.str.trim().length;
        totalChars += len;
        if (it.isBold) boldChars += len;
        fontSum += it.fontSize * Math.max(1, len);
        if (prev) {
          const gap = it.x - (prev.x + prev.w);
          const needSpace =
            gap > Math.max(prev.fontSize, it.fontSize) * 0.16 &&
            !/\s$/.test(text) &&
            !/^\s/.test(it.str) &&
            !/^[,.;:!?)\]]/.test(it.str) &&
            !/[([\-/]$/.test(text);
          if (needSpace) text += ' ';
        }
        text += it.str;
        prev = it;
      }
      const cleaned = text.replace(/\s+/g, ' ').trim();
      if (cleaned) {
        const avgFont = totalChars ? fontSum / totalChars : line.fontSize;
        const firstWord = cleaned.split(/\s+/)[0] || '';
        // 估算首词宽度：用于判断上一行是否因栏宽不够才折行（避免把目录/列表项合并成一大段）
        const lineW = Math.max(1, maxX - minX);
        const firstWordW = Math.max(
          avgFont * firstWord.length * 0.52,
          (lineW * firstWord.length) / Math.max(1, cleaned.length)
        );
        out.push({
          text: cleaned,
          x: minX,
          maxX,
          y: minY,
          topY: maxY,
          baselineY: seg[0].y,
          fontSize: avgFont,
          firstWordW,
          isBold: totalChars > 0 && boldChars / totalChars >= 0.6,
          linkId: seg.find((it) => it.linkId != null)?.linkId ?? null,
        });
      }
    }
  }
  return out;
}

function mergeLinesToParagraphs(lines, colLeft, colRight, medianFont, pageW, pageH) {
  if (!lines.length) return [];
  const colW = Math.max(1, colRight - colLeft);
  const colMid = (colLeft + colRight) / 2;
  const paras = [];
  let cur = null;

  const pushCur = () => {
    if (!cur) return;
    const text = cur.text.replace(/\s+/g, ' ').trim();
    if (text) {
      // 适当向左右略扩覆盖字形边缘，上下保持紧凑避免侵占紧邻图块（如 Logo 下方日期）
      const padX = Math.max(2.5, cur.maxFont * 0.22);
      const padY = Math.min(1.2, cur.maxFont * 0.08);
      const x = Math.max(0, (cur.minX - padX * 0.4) / pageW);
      const y = Math.max(0, (pageH - (cur.maxY + padY)) / pageH);
      const w = Math.min(1 - x, Math.max(0.02, (cur.maxX - cur.minX + padX * 1.6) / pageW));
      const h = Math.min(1 - y, Math.max(0.015, (cur.maxY - cur.minY + padY * 2) / pageH));
      const leftGap = cur.minX - colLeft;
      const rightGap = colRight - cur.maxX;
      // 只有真正左右对称留白（且非贴左对齐、每行均居中）才判定为居中对齐，避免误把普通左对齐短段居中
      const centered =
        cur.allLinesCentered &&
        cur.lineCount <= 3 &&
        leftGap >= colW * 0.06 &&
        rightGap >= colW * 0.06 &&
        Math.abs(leftGap - rightGap) <= colW * 0.06;
      const isHeading = cur.maxFont >= medianFont * 1.18 && text.length <= 160;
      paras.push({
        text,
        isHeading,
        isBold: isHeading || cur.boldLines / cur.lineCount >= 0.6,
        align: centered ? 'center' : 'left',
        lineCount: cur.lineCount,
        fontRatio: cur.avgFont / pageH,
        bbox: { x, y, w, h },
      });
    }
    cur = null;
  };

  const isLineCentered = (line) => {
    const lg = line.x - colLeft;
    const rg = colRight - line.maxX;
    return lg >= colW * 0.06 && rg >= colW * 0.06 && Math.abs(lg - rg) <= colW * 0.07;
  };

  for (const line of lines) {
    if (!cur) {
      cur = {
        text: line.text,
        minX: line.x,
        maxX: line.maxX,
        minY: line.y,
        maxY: line.topY,
        lastBaselineY: line.baselineY,
        lastMaxX: line.maxX,
        lastFont: line.fontSize,
        lastBold: line.isBold,
        lastLinkId: line.linkId,
        maxFont: line.fontSize,
        avgFont: line.fontSize,
        lineCount: 1,
        boldLines: line.isBold ? 1 : 0,
        allLinesCentered: isLineCentered(line),
      };
      continue;
    }

    const vGap = cur.lastBaselineY - line.baselineY;
    const refFont = Math.max(cur.lastFont, line.fontSize);
    const fontChanged = Math.abs(cur.lastFont - line.fontSize) > refFont * 0.11;
    const boldHeadingBreak = cur.lastBold && !line.isBold && cur.lineCount <= 2 && cur.text.length <= 80;
    const diffLink =
      (cur.lastLinkId != null || line.linkId != null) && cur.lastLinkId !== line.linkId;
    const largeGap = vGap > refFont * 1.65 || vGap < -refFont * 0.5;
    const horizDisjoint = line.maxX < cur.minX - refFont || line.x > cur.maxX + refFont;
    const bulletStart = /^(?:[•●▪■◦\-–—*]|\(?[0-9]{1,2}[.)]|\[\d+\])\s+/.test(line.text);
    // 关键：如果上一行末尾加上本行第一个词仍远小于有效栏宽，说明上一行是主动换行（如目录项、无标点列表、短标题）而非自动折行
    const effectiveRight = Math.max(colRight, colLeft + Math.min(pageW * 0.42, Math.max(colW, 180)));
    const hardLineBreak =
      cur.lastMaxX + line.firstWordW + refFont * 1.6 < effectiveRight &&
      !/[-–—]$/.test(cur.text);
    const prevEndedShort =
      colRight > 0 && cur.lastMaxX < colRight - refFont * 2.5 && /[.?!:。？！]$/.test(cur.text);
    const indented = line.x - cur.minX > refFont * 1.1 && /[.?!:。？！]$/.test(cur.text);

    if (
      fontChanged ||
      boldHeadingBreak ||
      diffLink ||
      largeGap ||
      horizDisjoint ||
      bulletStart ||
      hardLineBreak ||
      prevEndedShort ||
      indented
    ) {
      pushCur();
      cur = {
        text: line.text,
        minX: line.x,
        maxX: line.maxX,
        minY: line.y,
        maxY: line.topY,
        lastBaselineY: line.baselineY,
        lastMaxX: line.maxX,
        lastFont: line.fontSize,
        lastBold: line.isBold,
        lastLinkId: line.linkId,
        maxFont: line.fontSize,
        avgFont: line.fontSize,
        lineCount: 1,
        boldLines: line.isBold ? 1 : 0,
        allLinesCentered: isLineCentered(line),
      };
    } else {
      if (/[A-Za-z]-$/.test(cur.text) && /^[a-z]/.test(line.text)) {
        cur.text = cur.text.slice(0, -1) + line.text;
      } else {
        cur.text += ' ' + line.text;
      }
      cur.minX = Math.min(cur.minX, line.x);
      cur.maxX = Math.max(cur.maxX, line.maxX);
      cur.minY = Math.min(cur.minY, line.y);
      cur.maxY = Math.max(cur.maxY, line.topY);
      cur.lastBaselineY = line.baselineY;
      cur.lastMaxX = line.maxX;
      cur.lastFont = line.fontSize;
      cur.lastBold = line.isBold;
      cur.lastLinkId = line.linkId;
      cur.maxFont = Math.max(cur.maxFont, line.fontSize);
      cur.avgFont = (cur.avgFont * cur.lineCount + line.fontSize) / (cur.lineCount + 1);
      cur.lineCount++;
      if (line.isBold) cur.boldLines++;
      if (!isLineCentered(line)) cur.allLinesCentered = false;
    }
  }
  pushCur();
  return paras;
}

async function extractPageParagraphs(page) {
  const vp = page.getViewport({ scale: 1 });
  const W = vp.width;
  const H = vp.height;
  const tc = await page.getTextContent();
  const styles = tc.styles || {};
  // 读取页面 Link 标注（如目录每一项各自对应一个 Link rect），避免不同目录链接被合并成一段
  let linkRects = [];
  try {
    const annots = await page.getAnnotations();
    linkRects = annots
      .filter((a) => a.subtype === 'Link' && Array.isArray(a.rect) && a.rect.length === 4)
      .map((a, idx) => ({
        id: idx,
        x0: Math.min(a.rect[0], a.rect[2]),
        y0: Math.min(a.rect[1], a.rect[3]),
        x1: Math.max(a.rect[0], a.rect[2]),
        y1: Math.max(a.rect[1], a.rect[3]),
      }));
  } catch {}

  const findLinkId = (x, y, w, h) => {
    const cx = x + w / 2;
    const cy = y + h * 0.35;
    for (const lr of linkRects) {
      if (cx >= lr.x0 - 2 && cx <= lr.x1 + 2 && cy >= lr.y0 - 2 && cy <= lr.y1 + 2) return lr.id;
    }
    return null;
  };

  const items = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const tx = it.transform;
    const fontSize = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 10;
    const h = it.height > 0 ? it.height : fontSize;
    const w = it.width > 0 ? it.width : fontSize * it.str.length * 0.5;
    const fontInfo = (it.fontName || '') + ' ' + (styles[it.fontName]?.fontFamily || '');
    const isBold = /bold|black|heavy|semibold|demi|bx\d/i.test(fontInfo);
    const linkId = linkRects.length ? findLinkId(tx[4], tx[5], w, h) : null;
    items.push({ str: it.str, x: tx[4], y: tx[5], w, h, fontSize, isBold, linkId });
  }
  if (!items.length) return [];

  const sizes = items.map((i) => i.fontSize).sort((a, b) => a - b);
  const medianFont = sizes[Math.floor(sizes.length / 2)] || 10;

  const mid = W / 2;
  const leftItems = items.filter((i) => i.x + i.w <= mid + W * 0.02);
  const rightItems = items.filter((i) => i.x >= mid - W * 0.02);
  const spanItems = items.filter((i) => i.x < mid - W * 0.02 && i.x + i.w > mid + W * 0.02);
  const isTwoCol =
    leftItems.length >= 4 &&
    rightItems.length >= 4 &&
    spanItems.length < (leftItems.length + rightItems.length) * 0.35;

  if (isTwoCol) {
    // 只有位于左右两栏都存在之前的顶部跨栏元素（标题、摘要等）才算 topSpan
    const bothTopY = Math.min(
      Math.max(...leftItems.map((i) => i.y)),
      Math.max(...rightItems.map((i) => i.y))
    );
    const colBotY = Math.min(...leftItems.map((i) => i.y), ...rightItems.map((i) => i.y));
    const topItems = items.filter((i) => i.y > bothTopY + medianFont * 1.8);
    const topSet = new Set(topItems);
    const botSpan = spanItems.filter((i) => !topSet.has(i) && i.y <= colBotY + medianFont * 2);
    const botSet = new Set(botSpan);
    const leftAll = leftItems.filter((i) => !topSet.has(i) && !botSet.has(i));
    const rightAll = rightItems.filter((i) => !topSet.has(i) && !botSet.has(i));
    const midSpan = spanItems.filter((i) => !topSet.has(i) && !botSet.has(i));

    const minX = (arr) => (arr.length ? Math.min(...arr.map((i) => i.x)) : 0);
    const maxX = (arr) => (arr.length ? Math.max(...arr.map((i) => i.x + i.w)) : W);

    return annotateFreeSpace([
      ...mergeLinesToParagraphs(groupLinesFromItems(topItems), 0, W, medianFont, W, H),
      ...mergeLinesToParagraphs(groupLinesFromItems(leftAll.concat(midSpan)), minX(leftAll), maxX(leftAll), medianFont, W, H),
      ...mergeLinesToParagraphs(groupLinesFromItems(rightAll), minX(rightAll), maxX(rightAll), medianFont, W, H),
      ...mergeLinesToParagraphs(groupLinesFromItems(botSpan), 0, W, medianFont, W, H),
    ]);
  }

  const lines = groupLinesFromItems(items);
  const colLeft = Math.min(...lines.map((l) => l.x), 0);
  const colRight = Math.max(...lines.map((l) => l.maxX), W);
  return annotateFreeSpace(mergeLinesToParagraphs(lines, colLeft, colRight, medianFont, W, H));
}

// 计算每个段落向右侧与向下方可安全扩展的空间（避免单行短文本如日期换行截断，也避免覆盖相邻栏/下一段）
function annotateFreeSpace(paras) {
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i];
    const b = p.bbox;
    let rightLimit = 0.97;
    let bottomLimit = 0.97;
    for (let j = 0; j < paras.length; j++) {
      if (i === j) continue;
      const o = paras[j].bbox;
      // 同一水平带、在右侧的邻块 -> 限制单行向右扩展
      const vOverlap = Math.min(b.y + b.h, o.y + o.h) - Math.max(b.y, o.y);
      if (vOverlap > Math.min(b.h, o.h) * 0.25 && o.x >= b.x + b.w - 0.015) {
        rightLimit = Math.min(rightLimit, o.x - 0.01);
      }
      // 同一垂直列、在下方的邻块 -> 限制多行向下扩展
      const hOverlap = Math.min(b.x + b.w, o.x + o.w) - Math.max(b.x, o.x);
      if (hOverlap > Math.min(b.w, o.w) * 0.15 && o.y >= b.y + b.h - 0.008) {
        bottomLimit = Math.min(bottomLimit, o.y - 0.006);
      }
    }
    p.maxW = Math.max(b.w, rightLimit - b.x);
    // 最多向下温和借用 1 行空隙，既不截断末行也不侵入下方插图
    p.maxH = Math.max(b.h, Math.min(bottomLimit - b.y, b.h * 1.28 + 0.018));
  }
  return paras;
}

// ---------------- 原版背景色与文字前景色采样 & 字号自适应 ----------------
function sampleRegionColors(canvas, bbox) {
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const cw = canvas.width;
    const ch = canvas.height;
    if (!cw || !ch) return { bg: '#ffffff', fg: '#111827' };
    const x0 = Math.max(0, Math.floor(bbox.x * cw) - 1);
    const y0 = Math.max(0, Math.floor(bbox.y * ch) - 1);
    const x1 = Math.min(cw - 1, Math.ceil((bbox.x + bbox.w) * cw) + 1);
    const y1 = Math.min(ch - 1, Math.ceil((bbox.y + bbox.h) * ch) + 1);
    const pts = [
      [x0, y0], [x1, y0], [x0, y1], [x1, y1],
      [Math.floor((x0 + x1) / 2), y0], [Math.floor((x0 + x1) / 2), y1],
      [x0, Math.floor((y0 + y1) / 2)], [x1, Math.floor((y0 + y1) / 2)],
    ];
    const rs = [], gs = [], bs = [];
    for (const [px, py] of pts) {
      const d = ctx.getImageData(px, py, 1, 1).data;
      if (d[3] < 20) continue;
      rs.push(d[0]);
      gs.push(d[1]);
      bs.push(d[2]);
    }
    if (!rs.length) return { bg: '#ffffff', fg: '#111827' };
    const med = (arr) => arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)];
    const r = med(rs);
    const g = med(gs);
    const b = med(bs);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    let fg = lum < 130 ? '#f9fafb' : '#111827';

    // 采样文字区域内部高对比像素，还原彩色标题/红字目录链接等原文字色
    const bw = Math.max(1, x1 - x0);
    const bh = Math.max(1, y1 - y0);
    if (bw * bh > 4) {
      const img = ctx.getImageData(x0, y0, bw, bh).data;
      const step = Math.max(1, Math.floor(Math.sqrt((bw * bh) / 160)));
      const inks = [];
      for (let py = 0; py < bh; py += step) {
        for (let px = 0; px < bw; px += step) {
          const idx = (py * bw + px) * 4;
          if (img[idx + 3] < 120) continue;
          const ir = img[idx], ig = img[idx + 1], ib = img[idx + 2];
          const dist = Math.abs(ir - r) + Math.abs(ig - g) + Math.abs(ib - b);
          if (dist > 140) inks.push([dist, ir, ig, ib]);
        }
      }
      if (inks.length >= 4) {
        // 取对比度最高的前 35% 像素（避开抗锯齿淡边缘），取中位 RGB
        inks.sort((a, b) => b[0] - a[0]);
        const top = inks.slice(0, Math.max(3, Math.ceil(inks.length * 0.35)));
        const fr = med(top.map((t) => t[1]));
        const fgG = med(top.map((t) => t[2]));
        const fb = med(top.map((t) => t[3]));
        const sat = Math.max(fr, fgG, fb) - Math.min(fr, fgG, fb);
        if (sat > 45) fg = `rgb(${fr}, ${fgG}, ${fb})`;
      }
    }
    return { bg: `rgb(${r}, ${g}, ${b})`, fg };
  } catch {
    return { bg: '#ffffff', fg: '#111827' };
  }
}

function fitOverlayText(el, p, cssW, cssH) {
  const basePx = (p.fontRatio || 0.014) * (cssH || 840) * 0.92;
  const origH = p.bbox.h * (cssH || 840);
  const maxH = (p.maxH || p.bbox.h) * (cssH || 840);
  const maxW = (p.maxW || p.bbox.w) * (cssW || 600);

  if (p.lineCount === 1) {
    // 单行文本（日期、标题、小标签等）：优先单行不换行自然延伸到右侧空白，超出可用宽度才微缩字号或换行
    let size = Math.max(8, basePx);
    const minPx = Math.max(7.5, basePx * 0.68);
    el.style.fontSize = size.toFixed(1) + 'px';
    el.style.whiteSpace = 'nowrap';
    for (let i = 0; i < 6 && el.scrollWidth > maxW + 1 && size > minPx; i++) {
      size = Math.max(minPx, size * 0.91);
      el.style.fontSize = size.toFixed(1) + 'px';
    }
    if (el.scrollWidth > maxW + 2) {
      el.style.whiteSpace = 'normal';
      el.style.display = 'block';
      el.style.lineHeight = '1.25';
    }
    return;
  }

  // 多行正文：优先贴合原段落高度；若中文略长，先温和收紧行高与字号，确保绝不截断文字
  let size = Math.max(8, basePx);
  const softMin = Math.max(8, basePx * 0.78);
  const hardMin = Math.max(7.5, basePx * 0.62);
  el.style.fontSize = size.toFixed(1) + 'px';
  el.style.lineHeight = '1.38';

  if (el.scrollHeight > origH + 2) el.style.lineHeight = '1.28';
  for (let i = 0; i < 4 && el.scrollHeight > origH + 2 && size > softMin; i++) {
    size = Math.max(softMin, size * 0.93);
    el.style.fontSize = size.toFixed(1) + 'px';
  }
  if (el.scrollHeight > maxH + 1) {
    el.style.lineHeight = '1.2';
    for (let i = 0; i < 5 && el.scrollHeight > maxH + 1 && size > hardMin; i++) {
      size = Math.max(hardMin, size * 0.92);
      el.style.fontSize = size.toFixed(1) + 'px';
    }
  }
}

// ---------------- UI 与设置 ----------------
function showAlert(html, isErr = false) {
  const box = $('loadAlert');
  box.innerHTML = html;
  box.className = isErr ? 'alert-box err' : 'alert-box';
  box.hidden = false;
}

function hideAlert() {
  $('loadAlert').hidden = true;
}

function updateUsagePill() {
  const total = docUsage.prompt + docUsage.completion;
  const pill = $('usagePill');
  pill.hidden = !pdfDoc;
  if (!pdfDoc) return;
  const costTxt =
    docUsage.requests > 0 && docUsage.unpricedRequests === docUsage.requests && docUsage.cost === 0
      ? '未知单价'
      : BT.formatCost(docUsage.cost);
  pill.textContent = `${BT.formatTokens(total)} tokens · ${costTxt}`;
  pill.title = `本 PDF 累计：输入 ${docUsage.prompt.toLocaleString('zh-CN')} / 输出 ${docUsage.completion.toLocaleString('zh-CN')} / 本地缓存命中 ${docUsage.cacheHits} 段`;
}

function renderModelSelect() {
  const sel = $('modelSel');
  sel.innerHTML = '';
  const isLocal = BT.isLocalUrl(settings.baseUrl);
  const currentVal = (isLocal ? 'local::' : 'cloud::') + settings.model;

  if (detectedLocal?.running && detectedLocal.models?.length) {
    const grp = document.createElement('optgroup');
    grp.label = detectedLocal.provider === 'ollama' ? '本地 Ollama（免费）' : '本地模型（免费）';
    detectedLocal.models.forEach((m) => {
      const tag = m.loaded ? ' · 运行中' : m.paramSize ? ` · ${m.paramSize}` : '';
      grp.appendChild(new Option(`${m.name}${tag}`, 'local::' + m.name));
    });
    if (isLocal && !detectedLocal.models.some((m) => m.name === settings.model)) {
      grp.appendChild(new Option(`${settings.model}（本地）`, currentVal));
    }
    sel.appendChild(grp);
  } else if (isLocal) {
    const grp = document.createElement('optgroup');
    grp.label = '本地模型';
    grp.appendChild(new Option(`${settings.model}（本地）`, currentVal));
    sel.appendChild(grp);
  }

  const cloudGrp = document.createElement('optgroup');
  cloudGrp.label = '阿里云百炼（云端）';
  BT.MODEL_PRESETS.forEach((p) => cloudGrp.appendChild(new Option(p.label, 'cloud::' + p.value)));
  if (!isLocal && !BT.MODEL_PRESETS.some((p) => p.value === settings.model)) {
    cloudGrp.appendChild(new Option(`${settings.model}（自定义）`, currentVal));
  }
  sel.appendChild(cloudGrp);
  sel.value = currentVal;
}

function applyViewClasses() {
  const v = $('viewer');
  v.classList.toggle('layout-overlay', layoutMode === 'overlay');
  v.classList.toggle('layout-single', layoutMode === 'single');
  v.classList.toggle('layout-list', layoutMode === 'list');
  v.classList.toggle('mode-translation', displayMode === 'translation');
  $('modeSeg').hidden = layoutMode !== 'list';
  document.querySelectorAll('#layoutSeg button').forEach((b) => b.classList.toggle('active', b.dataset.v === layoutMode));
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.v === displayMode));
}

// ---------------- 渲染单页（原版 Canvas + 译文原版 Canvas 拷贝） ----------------
async function renderPageCanvases(pState) {
  if (!pdfDoc || pState.renderingCanvas) return;
  pState.renderingCanvas = true;
  try {
    const page = await pdfDoc.getPage(pState.num);
    const refPane = layoutMode === 'single' ? pState.overlayPane : pState.origPane;
    const maxW = layoutMode === 'single' ? 900 : 730;
    const containerW = Math.max(320, Math.min(maxW, (refPane.clientWidth || maxW) - 24));
    const baseVp = page.getViewport({ scale: 1 });
    const cssScale = (containerW / baseVp.width) * zoom;
    const cssW = Math.floor(baseVp.width * cssScale);
    const cssH = Math.floor(baseVp.height * cssScale);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const vp = page.getViewport({ scale: cssScale * dpr });

    const cOrig = pState.origCanvas;
    cOrig.width = Math.floor(vp.width);
    cOrig.height = Math.floor(vp.height);
    cOrig.style.width = cssW + 'px';
    cOrig.style.height = cssH + 'px';

    await page.render({ canvasContext: cOrig.getContext('2d'), viewport: vp }).promise;

    // 直接拷贝像素到右侧「原版译文」底图 Canvas，速度极快（仅渲染一次 PDF.js）
    const cOv = pState.overlayCanvas;
    cOv.width = cOrig.width;
    cOv.height = cOrig.height;
    cOv.style.width = cssW + 'px';
    cOv.style.height = cssH + 'px';
    cOv.getContext('2d').drawImage(cOrig, 0, 0);

    pState.cssW = cssW;
    pState.cssH = cssH;
    pState.renderedKey = `${layoutMode}:${zoom}`;

    // 重新采样底色并自适应所有覆盖译文块字号
    pState.paras.forEach((p) => {
      if (p.needTranslate && p.ovEl) {
        p.colors = sampleRegionColors(cOrig, p.bbox);
        renderOverlayBlock(pState, p);
      }
    });
  } finally {
    pState.renderingCanvas = false;
  }
}

function updatePageStatus(pState) {
  const total = pState.paras.filter((p) => p.needTranslate).length;
  const done = pState.paras.filter((p) => p.needTranslate && p.status === 'done').length;
  const err = pState.paras.filter((p) => p.status === 'error').length;
  if (!pState.paras.length) {
    pState.statusEl.textContent = '本页无可选中文本（可能是扫描图片页）';
  } else if (total === 0) {
    pState.statusEl.textContent = `共 ${pState.paras.length} 段（无需翻译）`;
  } else {
    let s = `已译 ${done}/${total} 段`;
    if (err) s += ` · 失败 ${err}`;
    pState.statusEl.textContent = s;
  }
}

function renderListPara(p) {
  if (!p.trEl) return;
  const tr = p.trEl;
  tr.className = 'para-tr';
  if (!p.needTranslate) {
    tr.textContent = p.text;
    return;
  }
  if (p.status === 'loading') {
    tr.classList.add('loading');
    tr.textContent = '翻译中…';
  } else if (p.status === 'done') {
    tr.textContent = p.translation;
  } else if (p.status === 'error') {
    tr.classList.add('error');
    tr.textContent = `⚠ 翻译失败（${p.error || '点击重试'}），点击重试`;
  } else {
    tr.classList.add('loading');
    tr.textContent = '等待翻译…';
  }
}

function renderOverlayBlock(pState, p) {
  if (!p.ovEl || !p.needTranslate) return;
  const el = p.ovEl;
  const b = p.bbox;
  const isSingle = p.lineCount === 1;
  el.style.top = b.y * 100 + '%';
  el.style.minHeight = b.h * 100 + '%';
  el.style.height = 'auto';
  el.style.display = '';
  el.style.whiteSpace = '';
  el.style.transform = '';
  if (isSingle && p.align === 'center') {
    el.style.left = (b.x + b.w / 2) * 100 + '%';
    el.style.transform = 'translateX(-50%)';
    el.style.minWidth = b.w * 100 + '%';
    el.style.width = 'max-content';
    el.style.maxWidth = '94%';
  } else if (isSingle) {
    el.style.left = b.x * 100 + '%';
    el.style.minWidth = b.w * 100 + '%';
    el.style.width = 'max-content';
    el.style.maxWidth = (p.maxW || b.w) * 100 + '%';
  } else {
    el.style.left = b.x * 100 + '%';
    el.style.minWidth = '';
    el.style.maxWidth = '';
    el.style.width = b.w * 100 + '%';
  }
  el.className =
    'ov-block' +
    (isSingle ? ' single-line' : '') +
    (!isSingle && p.lineCount >= 2 && p.align === 'left' ? ' justify' : '') +
    (p.isBold ? ' bold' : '') +
    (p.align === 'center' ? ' center' : '');

  if (p.status === 'done') {
    if (p.showOrig) {
      el.classList.add('showing-orig');
      el.style.background = 'transparent';
      el.style.height = b.h * 100 + '%';
      el.textContent = '';
      el.title = '已显示原文，点击切回中文译文';
      return;
    }
    const colors = p.colors || { bg: '#ffffff', fg: '#111827' };
    el.style.background = colors.bg;
    el.style.color = colors.fg;
    el.textContent = p.translation;
    el.title = '点击可临时切回原文对照';
    fitOverlayText(el, p, pState.cssW, pState.cssH);
  } else if (p.status === 'loading') {
    el.style.height = b.h * 100 + '%';
    el.classList.add('loading');
    el.textContent = '翻译中…';
  } else if (p.status === 'error') {
    el.style.height = b.h * 100 + '%';
    el.classList.add('error');
    el.textContent = '⚠ 失败，点击重试';
    el.title = p.error || '';
  } else {
    el.style.height = b.h * 100 + '%';
    el.classList.add('loading');
    el.textContent = '';
  }
}

async function translateItems(pState, targets, myGen) {
  if (!targets.length) return;
  if (BT.needsApiKey(settings) && !settings.apiKey) {
    targets.forEach((p) => {
      p.status = 'error';
      p.error = '请先在设置页填写 API Key（或切换本地 Ollama）';
      renderListPara(p);
      renderOverlayBlock(pState, p);
    });
    updatePageStatus(pState);
    return;
  }

  targets.forEach((p) => {
    p.status = 'loading';
    renderListPara(p);
    renderOverlayBlock(pState, p);
  });

  const maxBatch = Math.max(1, Number(settings.batchSize) || 12);
  const maxChars = Math.max(200, Number(settings.batchChars) || 2800);
  const batches = [];
  let cur = [];
  let chars = 0;
  for (const p of targets) {
    if (cur.length && (cur.length >= maxBatch || chars + p.text.length > maxChars)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(p);
    chars += p.text.length;
  }
  if (cur.length) batches.push(cur);

  await Promise.all(
    batches.map(async (batch) => {
      let res;
      try {
        res = await chrome.runtime.sendMessage({
          type: 'translate',
          texts: batch.map((p) => p.text),
          context: { title: docName },
        });
      } catch (e) {
        res = { ok: false, error: e.message || String(e) };
      }
      if (myGen !== docGen) return;
      if (res?.ok && res.usage) {
        docUsage.prompt += res.usage.prompt || 0;
        docUsage.completion += res.usage.completion || 0;
        docUsage.cost += res.usage.cost || 0;
        docUsage.cacheHits += res.usage.cacheHits || 0;
        docUsage.requests += res.usage.requests || 0;
        docUsage.unpricedRequests += res.usage.unpricedRequests || 0;
        updateUsagePill();
      }
      batch.forEach((p, idx) => {
        if (res?.ok) {
          p.status = 'done';
          p.translation = (res.translations[idx] || '').trim() || p.text;
        } else {
          p.status = 'error';
          p.error = res?.error || '未知错误';
        }
        renderListPara(p);
        renderOverlayBlock(pState, p);
      });
      updatePageStatus(pState);
    })
  );
}

function showHighlight(pState, bbox) {
  pState.hlBox.style.left = bbox.x * 100 + '%';
  pState.hlBox.style.top = bbox.y * 100 + '%';
  pState.hlBox.style.width = bbox.w * 100 + '%';
  pState.hlBox.style.height = bbox.h * 100 + '%';
  pState.hlBox.hidden = false;
}

function hideHighlight(pState) {
  pState.hlBox.hidden = true;
}

async function ensurePageLoaded(pState, { forceRetranslate = false } = {}) {
  const myGen = docGen;
  const needRender = pState.renderedKey !== `${layoutMode}:${zoom}`;
  if (needRender) {
    await renderPageCanvases(pState).catch((e) => console.warn('PDF 渲染失败', e));
  }
  if (myGen !== docGen) return;

  if (!pState.extracted) {
    pState.extracted = true;
    pState.statusEl.textContent = '正在解析版面与段落…';
    const page = await pdfDoc.getPage(pState.num);
    if (myGen !== docGen) return;
    const rawParas = await extractPageParagraphs(page);
    if (myGen !== docGen) return;

    pState.paras = rawParas.map((rp) => ({
      ...rp,
      needTranslate: shouldTranslateText(rp.text),
      status: 'idle',
      translation: '',
      error: '',
      showOrig: false,
      colors: sampleRegionColors(pState.origCanvas, rp.bbox),
      trEl: null,
      ovEl: null,
    }));

    pState.paraList.innerHTML = '';
    pState.ovLayer.innerHTML = '';

    if (!pState.paras.length) {
      const empty = document.createElement('div');
      empty.className = 'para-empty';
      empty.textContent = '本页未提取到可选中文本（可能是纯图片或扫描件）。';
      pState.paraList.appendChild(empty);
    } else {
      for (const p of pState.paras) {
        // 1) 右侧段落列表项
        const item = document.createElement('div');
        item.className = 'para-item' + (p.isHeading ? ' heading' : '');
        const srcEl = document.createElement('div');
        srcEl.className = 'para-src';
        srcEl.textContent = p.text;
        const trEl = document.createElement('div');
        trEl.className = 'para-tr';
        p.trEl = trEl;
        renderListPara(p);
        item.addEventListener('mouseenter', () => showHighlight(pState, p.bbox));
        item.addEventListener('mouseleave', () => hideHighlight(pState));
        trEl.addEventListener('click', () => p.status === 'error' && translateItems(pState, [p], docGen));
        item.append(srcEl, trEl);
        pState.paraList.appendChild(item);

        // 2) 原版排版覆盖层块（仅覆盖需要翻译的段落，公式/图注数字保持原版不动）
        if (p.needTranslate) {
          const ov = document.createElement('div');
          p.ovEl = ov;
          renderOverlayBlock(pState, p);
          ov.addEventListener('mouseenter', () => {
            showHighlight(pState, p.bbox);
            if (layoutMode === 'single' && p.status === 'done' && !p.showOrig) {
              $('origTipText').textContent = p.text;
              $('origTip').hidden = false;
            }
          });
          ov.addEventListener('mouseleave', () => {
            hideHighlight(pState);
            $('origTip').hidden = true;
          });
          ov.addEventListener('click', () => {
            if (p.status === 'error') {
              translateItems(pState, [p], docGen);
            } else if (p.status === 'done') {
              p.showOrig = !p.showOrig;
              renderOverlayBlock(pState, p);
            }
          });
          pState.ovLayer.appendChild(ov);
        }
      }
    }
    updatePageStatus(pState);
  }

  if (forceRetranslate) {
    pState.paras.forEach((p) => {
      p.needTranslate = shouldTranslateText(p.text);
      p.status = 'idle';
      p.translation = '';
      p.error = '';
      p.showOrig = false;
      renderListPara(p);
      renderOverlayBlock(pState, p);
    });
  }

  const todo = pState.paras.filter((p) => p.needTranslate && p.status === 'idle');
  if (todo.length) await translateItems(pState, todo, myGen);
}

// ---------------- 打开 PDF 文档 ----------------
async function openPdfData(uint8Array, name) {
  docGen++;
  if (io) {
    io.disconnect();
    io = null;
  }
  if (pdfDoc) {
    try {
      await pdfDoc.destroy();
    } catch {}
    pdfDoc = null;
  }
  Object.assign(docUsage, { prompt: 0, completion: 0, cost: 0, cacheHits: 0, requests: 0, unpricedRequests: 0 });
  hideAlert();

  docName = name || 'document.pdf';
  $('docTitle').textContent = docName;
  $('docTitle').title = docName;
  document.title = `${docName} - OpenTranslate PDF`;

  const loadingTask = pdfjsLib.getDocument({
    data: uint8Array,
    cMapUrl: chrome.runtime.getURL('vendor/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: chrome.runtime.getURL('vendor/standard_fonts/'),
  });
  pdfDoc = await loadingTask.promise;

  $('emptyState').hidden = true;
  $('viewer').hidden = false;
  $('pageNav').hidden = false;
  $('zoomNav').hidden = false;
  $('translateAllBtn').hidden = false;
  $('printBtn').hidden = false;
  $('exportBtn').hidden = false;
  $('pageTotal').textContent = String(pdfDoc.numPages);
  $('pageInput').max = String(pdfDoc.numPages);
  $('pageInput').value = '1';
  updateUsagePill();

  const viewer = $('viewer');
  viewer.innerHTML = '';
  pages = [];

  for (let i = 1; i <= pdfDoc.numPages; i++) {
    const shell = document.createElement('section');
    shell.className = 'page-shell';
    shell.dataset.page = String(i);

    const header = document.createElement('div');
    header.className = 'page-header';
    const leftInfo = document.createElement('span');
    leftInfo.innerHTML = `<strong>第 ${i} 页</strong> · <span class="p-status">等待进入视口…</span>`;
    const acts = document.createElement('div');
    acts.className = 'page-header-actions';
    const toggleOrigBtn = document.createElement('button');
    toggleOrigBtn.className = 'btn btn-sm';
    toggleOrigBtn.type = 'button';
    toggleOrigBtn.textContent = '本页原文/译文';
    const reBtn = document.createElement('button');
    reBtn.className = 'btn btn-sm';
    reBtn.type = 'button';
    reBtn.textContent = '重译此页';
    acts.append(toggleOrigBtn, reBtn);
    header.append(leftInfo, acts);

    const body = document.createElement('div');
    body.className = 'page-body';

    // 左侧：原版 PDF
    const origPane = document.createElement('div');
    origPane.className = 'pdf-pane orig-pane';
    const origWrap = document.createElement('div');
    origWrap.className = 'canvas-wrap';
    const origCanvas = document.createElement('canvas');
    const hlBox = document.createElement('div');
    hlBox.className = 'hl-box';
    hlBox.hidden = true;
    origWrap.append(origCanvas, hlBox);
    origPane.appendChild(origWrap);

    // 右侧 A：原版排版中文 PDF（底层保留原图/公式/图表，译文原位覆盖）
    const overlayPane = document.createElement('div');
    overlayPane.className = 'pdf-pane overlay-pane';
    const ovWrap = document.createElement('div');
    ovWrap.className = 'canvas-wrap';
    const overlayCanvas = document.createElement('canvas');
    const ovLayer = document.createElement('div');
    ovLayer.className = 'ov-layer';
    ovWrap.append(overlayCanvas, ovLayer);
    overlayPane.appendChild(ovWrap);

    // 右侧 B：双语段落列表
    const listPane = document.createElement('div');
    listPane.className = 'list-pane';
    const paraList = document.createElement('div');
    paraList.className = 'para-list';
    listPane.appendChild(paraList);

    body.append(origPane, overlayPane, listPane);
    shell.append(header, body);
    viewer.appendChild(shell);

    const pState = {
      num: i,
      row: shell,
      origPane,
      origCanvas,
      hlBox,
      overlayPane,
      overlayCanvas,
      ovLayer,
      paraList,
      statusEl: leftInfo.querySelector('.p-status'),
      extracted: false,
      renderedKey: '',
      renderingCanvas: false,
      cssW: 0,
      cssH: 0,
      allOrig: false,
      paras: [],
    };
    reBtn.onclick = () => ensurePageLoaded(pState, { forceRetranslate: true });
    toggleOrigBtn.onclick = () => {
      pState.allOrig = !pState.allOrig;
      pState.paras.forEach((p) => {
        if (p.status === 'done') {
          p.showOrig = pState.allOrig;
          renderOverlayBlock(pState, p);
        }
      });
    };
    pages.push(pState);
  }

  io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const num = Number(e.target.dataset.page);
        const pState = pages[num - 1];
        if (pState) ensurePageLoaded(pState);
      }
    },
    { rootMargin: '700px 0px 700px 0px' }
  );
  pages.forEach((p) => io.observe(p.row));

  window.onscroll = () => {
    const midY = window.innerHeight * 0.35;
    for (const p of pages) {
      const r = p.row.getBoundingClientRect();
      if (r.top <= midY && r.bottom >= midY) {
        $('pageInput').value = String(p.num);
        break;
      }
    }
  };
}

function filenameFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || 'document.pdf');
    return seg.endsWith('.pdf') ? seg : seg + '.pdf';
  } catch {
    return 'document.pdf';
  }
}

// 从 background 内存缓存加载（由已打开 PDF 页的 content.js 同源直接传入，零跨域）
function loadFromCacheId(cacheId) {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: 'pdf-download' });
    const chunks = [];
    let meta = {};
    port.onMessage.addListener((msg) => {
      if (msg.type === 'meta') meta = msg;
      else if (msg.type === 'chunk' && msg.b64) chunks.push(msg.b64);
      else if (msg.type === 'error') {
        port.disconnect();
        reject(new Error(msg.error));
      } else if (msg.type === 'done') {
        port.disconnect();
        const decoded = chunks.map((b64) => {
          const bin = atob(b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          return arr;
        });
        const total = decoded.reduce((s, a) => s + a.length, 0);
        const merged = new Uint8Array(total);
        let off = 0;
        for (const a of decoded) {
          merged.set(a, off);
          off += a.length;
        }
        resolve({ bytes: merged, name: meta.name || filenameFromUrl(meta.url || '') });
      }
    });
    port.postMessage({ type: 'get', cacheId });
  });
}

async function openPdfUrl(rawUrl) {
  const urlStr = rawUrl.trim();
  if (!urlStr) return;
  $('urlInput').value = urlStr;
  showAlert(`正在加载 PDF：<code>${urlStr.replace(/</g, '&lt;')}</code>…`);

  if (urlStr.startsWith('file://')) {
    try {
      const res = await fetch(urlStr);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      return await openPdfData(new Uint8Array(buf), filenameFromUrl(urlStr));
    } catch {
      showAlert(
        `<strong>浏览器默认限制扩展直接读取本地 <code>file://</code> 文件。</strong><br>
        1. 点击下方按钮选择该 PDF 文件（或直接拖入），立即使用；<br>
        2. 如需以后在 Chrome 打开本地 PDF 后直接点右侧「译」悬浮按钮就地翻译，请到 <code>chrome://extensions/</code> →「OpenTranslate」→ 详情中开启 <strong>「允许访问文件网址」</strong>。
        <div class="alert-actions"><button class="btn btn-sm btn-primary" id="alertPickBtn" type="button">选择本地 PDF 文件</button></div>`
      );
      $('alertPickBtn').onclick = () => $('fileInput').click();
      return;
    }
  }

  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    showAlert('链接格式不正确，请输入完整的 http:// 或 https:// PDF 地址。', true);
    return;
  }

  const tryFetch = async () => {
    const res = await fetch(urlStr, { credentials: 'include' }).catch(() => fetch(urlStr));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 5) throw new Error('返回内容不是有效的 PDF 文件');
    await openPdfData(new Uint8Array(buf), filenameFromUrl(urlStr));
  };

  try {
    await tryFetch();
  } catch (e) {
    const originPattern = `${parsed.protocol}//${parsed.hostname}/*`;
    const hasPerm = await chrome.permissions.contains({ origins: [originPattern] }).catch(() => false);
    if (!hasPerm) {
      showAlert(
        `加载在线 PDF 需要授权扩展访问 <code>${parsed.origin}</code>（以绕过浏览器跨域限制）。
        <div class="alert-actions"><button class="btn btn-sm btn-primary" id="grantUrlBtn" type="button">授权并加载此 PDF</button></div>`
      );
      $('grantUrlBtn').onclick = async () => {
        const ok = await chrome.permissions.request({ origins: [originPattern] }).catch(() => false);
        if (!ok) {
          showAlert('未授予访问权限，无法加载该在线 PDF。你也可以先将 PDF 下载到本地后拖入此页。', true);
          return;
        }
        try {
          await tryFetch();
        } catch (err2) {
          showAlert('加载 PDF 失败：' + (err2.message || String(err2)), true);
        }
      };
    } else {
      showAlert('加载 PDF 失败：' + (e.message || String(e)) + '。你也可以先下载到本地后直接拖入此页。', true);
    }
  }
}

async function openPdfFile(file) {
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    await openPdfData(new Uint8Array(buf), file.name);
  } catch (e) {
    showAlert('无法解析该 PDF 文件：' + (e.message || String(e)), true);
  }
}

function exportMarkdown() {
  if (!pages.length) return;
  const lines = [`# ${docName}`, ''];
  for (const p of pages) {
    if (!p.extracted) continue;
    lines.push(`## Page ${p.num}`, '');
    for (const para of p.paras) {
      const prefix = para.isHeading ? '### ' : '';
      if (displayMode === 'bilingual' || layoutMode !== 'list') {
        lines.push(`${prefix}${para.text}`, '');
        if (para.translation && para.translation !== para.text) {
          lines.push(`${prefix}${para.translation}`, '');
        }
      } else {
        lines.push(`${prefix}${para.translation || para.text}`, '');
      }
    }
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = docName.replace(/\.pdf$/i, '') + '-bilingual.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------------- 初始化 ----------------
async function init() {
  settings = await BT.getSettings();
  displayMode = settings.displayMode || 'bilingual';

  $('langSel').innerHTML = '';
  BT.TARGET_LANGS.forEach((l) => $('langSel').add(new Option(l.label, l.value)));
  $('langSel').value = settings.targetLang;
  renderModelSelect();
  applyViewClasses();

  chrome.runtime
    .sendMessage({ type: 'detectOllama', baseUrl: settings.baseUrl })
    .then((res) => {
      if (!res?.ok) return;
      detectedLocal = res;
      renderModelSelect();
    })
    .catch(() => {});

  $('openFileBtn').onclick = () => $('fileInput').click();
  $('pickPdfBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = (e) => {
    const f = e.target.files?.[0];
    if (f) openPdfFile(f);
    e.target.value = '';
  };
  $('loadUrlBtn').onclick = () => openPdfUrl($('urlInput').value);
  $('urlInput').addEventListener('keydown', (e) => e.key === 'Enter' && openPdfUrl($('urlInput').value));
  $('optionsBtn').onclick = () => chrome.runtime.openOptionsPage();
  $('printBtn').onclick = () => window.print();
  $('exportBtn').onclick = exportMarkdown;

  // 全局拖拽
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepth++;
      $('dropOverlay').hidden = false;
    }
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('dropOverlay').hidden = true;
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('dropOverlay').hidden = true;
    const f = e.dataTransfer?.files?.[0];
    if (f) openPdfFile(f);
  });

  // 切换排版视图（原版对照 / 原版译文 / 双语段落）
  document.querySelectorAll('#layoutSeg button').forEach((b) => {
    b.onclick = () => {
      layoutMode = b.dataset.v;
      applyViewClasses();
      pages.forEach((p) => {
        if (p.extracted) renderPageCanvases(p);
      });
    };
  });
  document.querySelectorAll('#modeSeg button').forEach((b) => {
    b.onclick = () => {
      displayMode = b.dataset.v;
      applyViewClasses();
    };
  });

  // 翻页与缩放
  const scrollToPage = (n) => {
    if (!pages.length) return;
    const idx = Math.min(pages.length, Math.max(1, Number(n) || 1));
    $('pageInput').value = String(idx);
    pages[idx - 1].row.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('prevPage').onclick = () => scrollToPage(Number($('pageInput').value) - 1);
  $('nextPage').onclick = () => scrollToPage(Number($('pageInput').value) + 1);
  $('pageInput').onchange = () => scrollToPage($('pageInput').value);

  const setZoom = (next) => {
    zoom = Math.round(Math.min(2.0, Math.max(0.6, next)) * 10) / 10;
    $('zoomLabel').textContent = Math.round(zoom * 100) + '%';
    pages.forEach((p) => {
      if (p.renderedKey) renderPageCanvases(p);
    });
  };
  $('zoomOut').onclick = () => setZoom(zoom - 0.1);
  $('zoomIn').onclick = () => setZoom(zoom + 0.1);

  const retranslateLoaded = () => {
    docGen++;
    pages.forEach((p) => {
      if (p.extracted) ensurePageLoaded(p, { forceRetranslate: true });
    });
  };
  $('modelSel').onchange = async (e) => {
    const val = e.target.value;
    const isLocalPick = val.startsWith('local::');
    const model = val.replace(/^(local|cloud)::/, '');
    const patch = { model };
    if (isLocalPick) {
      if (!BT.isLocalUrl(settings.baseUrl)) patch.cloudBaseUrl = settings.baseUrl;
      patch.baseUrl = detectedLocal?.baseUrl || BT.OLLAMA_DEFAULT_URL;
    } else {
      patch.baseUrl = settings.cloudBaseUrl || BT.BASE_URL_PRESETS[0].value;
    }
    await BT.saveSettings(patch);
    settings = await BT.getSettings();
    retranslateLoaded();
  };
  $('langSel').onchange = async (e) => {
    await BT.saveSettings({ targetLang: e.target.value });
    settings = await BT.getSettings();
    retranslateLoaded();
  };

  $('translateAllBtn').onclick = async () => {
    const btn = $('translateAllBtn');
    btn.disabled = true;
    btn.textContent = '正在翻译全部页…';
    try {
      for (const p of pages) {
        await ensurePageLoaded(p);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '翻译全部页';
    }
  };

  // 优先从 cacheId 加载（已打开 PDF 同源接管，无需重新请求也无跨域）；否则用 ?src=...
  const params = new URLSearchParams(location.search);
  const cacheId = params.get('cacheId');
  const src = params.get('src');
  if (cacheId) {
    try {
      showAlert('正在加载已打开的 PDF…');
      const { bytes, name } = await loadFromCacheId(cacheId);
      await openPdfData(bytes, name);
      return;
    } catch {
      if (src) return await openPdfUrl(src);
    }
  } else if (src) {
    await openPdfUrl(src);
  }
}

init();
