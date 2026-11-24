"use strict";

const { join } = require("node:path");
const { Resvg } = require("@resvg/resvg-js");
const { allowMethods, fail, handler } = require("./_lib/http");
const { findById } = require("./_lib/problems");

const WIDTH = 1200;
const HEIGHT = 630;
const LINE_WIDTH = 108;
const MAX_LINES = 6;
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;
const FONT = {
  fontFiles: [
    join(__dirname, "..", "assets", "og", "IBMPlexMono-Medium.ttf"),
    join(__dirname, "..", "assets", "og", "NotoSansCJKjp-Regular.otf")
  ],
  loadSystemFonts: false,
  defaultFontFamily: "IBM Plex Mono"
};
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function graphemes(text) {
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

function width(glyph) {
  return WIDE.test(glyph) ? 5 : 3;
}

function* tokens(text) {
  let word = [];
  for (const glyph of graphemes(text.trim().replace(/\s+/gu, " "))) {
    if (glyph === " " || WIDE.test(glyph)) {
      if (word.length) yield word;
      word = [];
      yield [glyph];
    } else {
      word.push(glyph);
    }
  }
  if (word.length) yield word;
}

function wrap(text) {
  const lines = [];
  let line = [];
  let used = 0;
  let space = false;
  function finishLine() {
    lines.push(line);
    line = [];
    used = 0;
  }
  for (const token of tokens(text)) {
    if (token[0] === " ") {
      space = true;
      continue;
    }
    const tokenWidth = token.reduce((sum, glyph) => sum + width(glyph), 0);
    if (used && used + (space ? width(" ") : 0) + tokenWidth > LINE_WIDTH) finishLine();
    if (used && space) {
      line.push(" ");
      used += width(" ");
    }
    space = false;
    for (const glyph of token) {
      const size = width(glyph);
      if (used + size > LINE_WIDTH) finishLine();
      line.push(glyph);
      used += size;
    }
  }
  if (line.length) lines.push(line);
  if (lines.length > MAX_LINES) {
    lines.length = MAX_LINES;
    const last = lines[MAX_LINES - 1];
    while (last.reduce((sum, glyph) => sum + width(glyph), width("…")) > LINE_WIDTH) last.pop();
    if (last.at(-1) === " ") last.pop();
    last.push("…");
  }
  return lines;
}

function escapeXml(text) {
  return text.replace(/[^\u{9}\u{A}\u{D}\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
    .replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

function fontRuns(line) {
  let start = 0;
  let spans = "";
  for (let end = 1; end <= line.length; end += 1) {
    const wide = WIDE.test(line[start]);
    if (end < line.length && WIDE.test(line[end]) === wide) continue;
    const family = wide ? "Noto Sans CJK JP" : "IBM Plex Mono";
    spans += `<tspan font-family="${family}">${escapeXml(line.slice(start, end).join(""))}</tspan>`;
    start = end;
  }
  return spans;
}

function renderPng(statement) {
  const lines = wrap(statement);
  const firstBaseline = 361 - (lines.length - 1) * 28;
  const text = lines.map((line, index) =>
    `<text x="120" y="${firstBaseline + index * 56}" xml:space="preserve">${fontRuns(line)}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
    <rect width="${WIDTH}" height="${HEIGHT}" fill="#faf9f6"/>
    <rect x="64" y="124" width="1072" height="442" rx="24" fill="#fff" stroke="#e4e4dd" stroke-width="2"/>
    <g font-family="IBM Plex Mono" font-weight="500">
      <text x="64" y="91" font-size="30" fill="#345c48">Someone Should Fix This</text>
      <g font-size="44" fill="#20221f">${text}</g>
    </g>
  </svg>`;
  return new Resvg(svg, { font: FONT }).render().asPng();
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET", "HEAD"])) return;
  const id = new URL(req.url, "http://x").searchParams.get("id");
  const problem = await findById(id);
  if (!problem) return fail(res, 404, "problem_not_found");

  const png = req.method === "HEAD" ? undefined : renderPng(problem.text);
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "public, max-age=300");
  res.end(png);
});
