"use strict";

const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { Resvg } = require("@resvg/resvg-js");

const WIDTH = 1200;
const HEIGHT = 630;
const TEXT_WIDTH = 968;
const DISPLAY = "Bricolage Grotesque";
const BODY = "DM Sans";
const CJK = "Noto Sans CJK JP";
const NOTO = "Noto Sans";
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;
const GREEK_CYRILLIC = /[\p{Script=Greek}\p{Script=Cyrillic}]/u;
const FONT = {
  fontFiles: ["BricolageGrotesque-Bold.ttf", "DMSans-SemiBold.ttf", "NotoSans-GreekCyrillic-Bold.ttf", "NotoSansCJKjp-Regular.otf"]
    .map((name) => join(__dirname, "..", "..", "assets", "og", name)),
  loadSystemFonts: false,
  defaultFontFamily: DISPLAY
};
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const number = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
let hasGlyph;

function glyphLookup(file) {
  const font = readFileSync(file);
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const table = 12 + i * 16;
    if (font.toString("ascii", table, table + 4) !== "cmap") continue;
    const cmap = font.readUInt32BE(table + 8);
    let unicode;
    let bmp;
    for (let j = 0; j < font.readUInt16BE(cmap + 2); j++) {
      const sub = cmap + font.readUInt32BE(cmap + 8 + j * 8);
      const format = font.readUInt16BE(sub);
      if (format === 12) unicode = sub;
      if (format === 4) bmp = sub;
    }
    if (unicode) {
      const groups = font.readUInt32BE(unicode + 12);
      return (code) => {
        let low = 0, high = groups - 1;
        while (low <= high) {
          const middle = (low + high) >>> 1;
          const group = unicode + 16 + middle * 12;
          const start = font.readUInt32BE(group), end = font.readUInt32BE(group + 4);
          if (code < start) high = middle - 1;
          else if (code > end) low = middle + 1;
          else return font.readUInt32BE(group + 8) + code - start !== 0;
        }
        return false;
      };
    }
    if (bmp) {
      const bytes = font.readUInt16BE(bmp + 6);
      const endCodes = bmp + 14;
      const startCodes = endCodes + bytes + 2;
      return (code) => {
        if (code > 0xffff) return false;
        for (let offset = 0; offset < bytes; offset += 2) {
          if (code > font.readUInt16BE(endCodes + offset)) continue;
          const start = font.readUInt16BE(startCodes + offset);
          if (code < start) return false;
          const delta = font.readUInt16BE(startCodes + bytes + offset);
          const range = startCodes + bytes * 2 + offset;
          const index = font.readUInt16BE(range);
          const glyph = index ? font.readUInt16BE(range + index + 2 * (code - start)) : code;
          return (!index || glyph !== 0) && ((glyph + delta) & 0xffff) !== 0;
        }
        return false;
      };
    }
  }
  return () => false;
}

function bylineFor(name) {
  if (!name) return "";
  hasGlyph ??= FONT.fontFiles.map(glyphLookup);
  const normalized = name.normalize("NFC");
  return Array.from(normalized).every((char) => hasGlyph.some((lookup) => lookup(char.codePointAt(0))))
    ? `Spotted by ${normalized}` : "";
}

function escapeXml(text) {
  return text.replace(/[^\u{9}\u{A}\u{D}\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
    .replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

function advance(glyph) {
  if (WIDE.test(glyph)) return 1.05;
  if (GREEK_CYRILLIC.test(glyph)) return /[\p{Lu}\p{Lt}жшщюмыω]/u.test(glyph) ? 1.35 : 0.89;
  const [base] = glyph.normalize("NFD");
  if (/[ ijlI.,:;!'|]/u.test(base)) return 0.33;
  if (/[frtJ1?–-]/u.test(base)) return 0.52;
  if (/[mMwW@%&æœÆŒ]/u.test(base)) return 1.12;
  if (/[a-z0-9]/u.test(base)) return 0.66;
  if (/[A-Z]/u.test(base)) return 0.79;
  return 1.3;
}

function* tokens(text) {
  let word = [];
  for (const { segment: glyph } of segmenter.segment(text.trim().replace(/\s+/gu, " "))) {
    if (glyph === " " || WIDE.test(glyph)) {
      if (word.length) yield word;
      word = [];
      yield [{ glyph, width: advance(glyph) }];
    } else {
      word.push({ glyph, width: advance(glyph) });
    }
  }
  if (word.length) yield word;
}

function wrap(parts, limit) {
  const lines = [];
  let line = [];
  let used = 0;
  let space;
  function finishLine() {
    lines.push(line);
    line = [];
    used = 0;
  }
  for (const token of parts) {
    if (token[0].glyph === " ") {
      space = token[0];
      continue;
    }
    const tokenWidth = token.reduce((sum, { width }) => sum + width, 0);
    if (used && used + (space?.width || 0) + tokenWidth > limit) finishLine();
    if (used && space) {
      line.push(space.glyph);
      used += space.width;
    }
    space = undefined;
    for (const { glyph, width } of token) {
      if (used + width > limit) finishLine();
      line.push(glyph);
      used += width;
    }
  }
  if (line.length) lines.push(line);
  return lines;
}

function fontFor(glyph) {
  if (WIDE.test(glyph)) return CJK;
  if (GREEK_CYRILLIC.test(glyph)) return NOTO;
  return DISPLAY;
}

function fontRuns(line) {
  let start = 0;
  let spans = "";
  for (let end = 1; end <= line.length; end += 1) {
    const family = fontFor(line[start]);
    if (end < line.length && fontFor(line[end]) === family) continue;
    const attrs = family === CJK ? ` font-family="${CJK}" font-weight="400"` :
      family === NOTO ? ` font-family="${NOTO}"` : "";
    spans += `<tspan${attrs}>${escapeXml(line.slice(start, end).join(""))}</tspan>`;
    start = end;
  }
  return spans;
}

function statement(text, bottom, { top = 209, x = 112, width = TEXT_WIDTH, maxSize = 68 } = {}) {
  const parts = [...tokens(text)];
  for (let size = maxSize; ; size -= 2) {
    const lines = wrap(parts, width / size);
    const spacing = Math.ceil(size * 1.16);
    if (lines.length * spacing > bottom - top && size > 20) continue;
    const baseline = (top + bottom - (lines.length - 1) * spacing) / 2 + size * 0.31;
    return `<g id="statement" font-family="${DISPLAY}" font-weight="700" font-size="${size}" fill="#292b26">${lines.map((line, i) =>
      `<text x="${x}" y="${baseline + i * spacing}" xml:space="preserve">${fontRuns(line)}</text>`).join("")}</g>`;
  }
}

function socialProof(counts) {
  return [
    [counts.like, (n) => `${n} would pay for a fix`],
    [counts.haveThisToo, (n) => `Same here: ${n}`],
    [counts.repost, (n) => `${n} ${counts.repost === 1 ? "share" : "shares"}`]
  ].filter(([count]) => Number.isFinite(count) && count > 0)
    .map(([count, label]) => label(number.format(count))).join(" · ");
}

function shareDomain(value) {
  const domain = value?.trim().toLowerCase() || "";
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  const labels = domain.split(".");
  if (domain.length > 253 || labels.length < 2 || !labels.every((part) => label.test(part))) return "";
  if (labels.slice(-2).join(".") === "vercel.app") return "";
  return domain;
}

function renderSvg(text, { counts = {}, hot = false, spottedBy } = {}) {
  const proof = socialProof(counts);
  const domain = shareDomain(process.env.SHARE_CARD_DOMAIN);
  const byline = bylineFor(spottedBy);
  const bylineSize = Math.min(20, Math.floor(962 / Math.max(1, Array.from(byline).length)));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
    <defs>
      <linearGradient id="paper" x2="1" y2="1">
        <stop stop-color="#faf8ff"/><stop offset="1" stop-color="#e7dff9"/>
      </linearGradient>
    </defs>
    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#paper)"/>
    <g fill="none" stroke="#dcd0f4" stroke-width="2">
      <circle cx="1104" cy="40" r="87"/><circle cx="1104" cy="40" r="110"/><circle cx="1104" cy="40" r="133"/>
    </g>
    <g transform="translate(66 36) rotate(-6 27 28)">
      <path d="M19 0h16a19 19 0 0 1 19 19v18a19 19 0 0 1-19 19H5a5 5 0 0 1-5-5V19A19 19 0 0 1 19 0Z" fill="#6450a5"/>
      <path d="M27 13v30M12 28h30M16.4 17.4l21.2 21.2M16.4 38.6l21.2-21.2" stroke="#fffdf8" stroke-width="5" stroke-linecap="round"/>
    </g>
    <text x="140" y="76" font-family="${DISPLAY}" font-weight="700" font-size="34" letter-spacing="-0.7" fill="#292b26">someone should fix this<tspan fill="#6450a5">.</tspan></text>
    <rect x="74" y="133" width="1064" height="405" rx="29" fill="#d4c6ed"/>
    <rect x="64" y="121" width="1072" height="408" rx="29" fill="#fff" stroke="#e4e0ed" stroke-width="2"/>
    <g font-family="${BODY}" font-weight="600">
      <circle cx="118" cy="172" r="5" fill="#6450a5"/>
      <text x="135" y="178" font-size="16" letter-spacing="2.2" fill="#514087">PROBLEM SPOTLIGHT</text>
      ${hot ? `<rect x="861" y="151" width="227" height="42" rx="21" fill="#fff2e5"/>
      <path d="M879 177l6-6 4 4 8-9m-6 0h6v6" fill="none" stroke="#8f4720" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="909" y="179" font-size="18" fill="#8f4720">Gaining momentum</text>` : ""}
      ${statement(text, byline.length ? (proof ? 417 : 467) : (proof ? 451 : 501))}
      ${byline ? `<text x="112" y="${proof ? 443 : 493}" font-family="${BODY}, ${DISPLAY}, ${NOTO}, ${CJK}" font-size="${bylineSize}" fill="#514087">${escapeXml(byline)}</text>` : ""}
      ${proof ? `<path d="M112 462h976" stroke="#eae8ef" stroke-width="2"/>
      <path d="M122 487c-5-7-16-1-8 7l8 8 8-8c8-8-3-14-8-7Z" fill="#c33f6a"/>
      <text x="147" y="500" font-size="23" fill="#514087">${proof}</text>` : ""}
      <g transform="translate(${domain ? 64 : 445} 552)">
        <rect width="310" height="49" rx="12" fill="#6450a5"/>
        <text x="22" y="32" font-size="25" fill="#fffdf8">Could you fix this?</text>
        <path d="M263 24h23m-8-8 8 8-8 8" fill="none" stroke="#fffdf8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
      ${domain ? `<text x="1136" y="584" text-anchor="end" font-size="${Math.min(23, Math.floor(700 / domain.length))}" fill="#514087">${domain}</text>` : ""}
    </g>
  </svg>`;
}

// Portrait 9:16 card for phone sharing (stories, status, chats). Content stays inside the
// middle of the frame so story UI at the top and bottom doesn't cover it.
const STORY_WIDTH = 1080;
const STORY_HEIGHT = 1920;

function renderStorySvg(text, { counts = {}, hot = false, spottedBy } = {}) {
  const proof = socialProof(counts);
  const domain = shareDomain(process.env.SHARE_CARD_DOMAIN) || "someoneshouldfix.com";
  const byline = bylineFor(spottedBy);
  const bylineSize = Math.min(34, Math.floor(1500 / Math.max(1, Array.from(byline).length)));
  const cardTop = 470, cardBottom = 1430;
  const textBottom = cardBottom - 70 - (byline ? 70 : 0) - (proof ? 100 : 0);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${STORY_WIDTH}" height="${STORY_HEIGHT}" viewBox="0 0 ${STORY_WIDTH} ${STORY_HEIGHT}">
    <defs>
      <linearGradient id="paper" x2="0.6" y2="1">
        <stop stop-color="#faf8ff"/><stop offset="1" stop-color="#ddd1f7"/>
      </linearGradient>
    </defs>
    <rect width="${STORY_WIDTH}" height="${STORY_HEIGHT}" fill="url(#paper)"/>
    <g fill="none" stroke="#d6c9f2" stroke-width="3">
      <circle cx="1000" cy="120" r="150"/><circle cx="1000" cy="120" r="190"/><circle cx="1000" cy="120" r="230"/>
      <circle cx="60" cy="1820" r="140"/><circle cx="60" cy="1820" r="180"/>
    </g>
    <g transform="translate(80 270) rotate(-6 40 42)">
      <path d="M28 0h24a28 28 0 0 1 28 28v27a28 28 0 0 1-28 28H8a8 8 0 0 1-8-8V28A28 28 0 0 1 28 0Z" fill="#6450a5"/>
      <path d="M40 19v45M18 42h45M24 26l32 32M24 58l32-32" stroke="#fffdf8" stroke-width="7.5" stroke-linecap="round"/>
    </g>
    <text x="196" y="330" font-family="${DISPLAY}" font-weight="700" font-size="50" letter-spacing="-1" fill="#292b26">someone should fix this<tspan fill="#6450a5">.</tspan></text>
    <rect x="96" y="${cardTop + 18}" width="904" height="${cardBottom - cardTop}" rx="44" fill="#d4c6ed"/>
    <rect x="80" y="${cardTop}" width="920" height="${cardBottom - cardTop}" rx="44" fill="#fff" stroke="#e4e0ed" stroke-width="3"/>
    <g font-family="${BODY}" font-weight="600">
      <circle cx="152" cy="${cardTop + 82}" r="8" fill="#6450a5"/>
      <text x="176" y="${cardTop + 92}" font-size="26" letter-spacing="3.5" fill="#514087">PROBLEM SPOTLIGHT</text>
      ${hot ? `<rect x="140" y="${cardTop + 128}" width="340" height="62" rx="31" fill="#fff2e5"/>
      <text x="176" y="${cardTop + 170}" font-size="28" fill="#8f4720">Gaining momentum</text>` : ""}
      ${statement(text, textBottom, { top: cardTop + (hot ? 220 : 150), x: 144, width: 840, maxSize: 92 })}
      ${byline ? `<text x="144" y="${textBottom + 60}" font-family="${BODY}, ${DISPLAY}, ${NOTO}, ${CJK}" font-size="${bylineSize}" fill="#514087">${escapeXml(byline)}</text>` : ""}
      ${proof ? `<path d="M144 ${cardBottom - 130}h792" stroke="#eae8ef" stroke-width="3"/>
      <path d="M160 ${cardBottom - 82}c-7-10-23-1-11 10l11 11 11-11c12-11-4-20-11-10Z" fill="#c33f6a"/>
      <text x="196" y="${cardBottom - 64}" font-size="30" fill="#514087">${proof}</text>` : ""}
      <g transform="translate(80 1520)">
        <rect width="920" height="112" rx="28" fill="#6450a5"/>
        <text x="460" y="72" text-anchor="middle" font-size="46" fill="#fffdf8">Could you fix this? →</text>
      </g>
      <text x="540" y="1700" text-anchor="middle" font-size="36" fill="#514087">${escapeXml(domain)}</text>
    </g>
  </svg>`;
}

// Dark theme: the cards are drawn in the light palette, then each colour is swapped for its
// dark counterpart, matching the site's dark mode.
const DARK = {
  "#faf8ff": "#1c1724", "#e7dff9": "#2d2340", "#ddd1f7": "#2d2340", "#dcd0f4": "#3a2f4a", "#d6c9f2": "#3a2f4a",
  "#d4c6ed": "#120e18", "#fff": "#26202f", "#e4e0ed": "#493e57", "#eae8ef": "#493e57",
  "#292b26": "#f3edf7", "#514087": "#c4b8d0", "#6450a5": "#c9b4fa", "#fffdf8": "#1c1724",
  "#fff2e5": "#4a2f1f", "#8f4720": "#ffcfa8", "#c33f6a": "#ff7aa2"
};

function themed(svg, theme) {
  if (theme !== "dark") return svg;
  return svg.replace(/(fill|stroke|stop-color)="(#[0-9a-f]{3,6})"/g, (match, attr, colour) =>
    DARK[colour] ? `${attr}="${DARK[colour]}"` : match);
}

function renderPng(text, engagement = {}) {
  return new Resvg(themed(renderSvg(text, engagement), engagement.theme), { font: FONT }).render().asPng();
}

function renderStoryPng(text, engagement = {}) {
  return new Resvg(themed(renderStorySvg(text, engagement), engagement.theme), { font: FONT }).render().asPng();
}

module.exports = { renderSvg, renderPng, renderStorySvg, renderStoryPng, themed };
