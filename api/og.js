"use strict";

const { join } = require("node:path");
const { Resvg } = require("@resvg/resvg-js");
const { allowMethods, fail, handler } = require("./_lib/http");
const { findById } = require("./_lib/problems");

const WIDTH = 1200;
const HEIGHT = 630;
const COLUMNS = 36;
const MAX_LINES = 6;
const FONT = {
  fontFiles: [join(__dirname, "..", "assets", "og", "IBMPlexMono-Medium.ttf")],
  loadSystemFonts: false,
  defaultFontFamily: "IBM Plex Mono"
};
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function graphemes(text) {
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

function wrap(text) {
  const lines = [];
  let line = [];
  for (const word of text.trim().split(/\s+/u)) {
    const letters = graphemes(word);
    if (line.length && line.length + 1 + letters.length > COLUMNS) {
      lines.push(line);
      line = [];
    }
    if (line.length) line.push(" ");
    for (const letter of letters) {
      if (line.length === COLUMNS) {
        lines.push(line);
        line = [];
      }
      line.push(letter);
    }
  }
  if (line.length) lines.push(line);
  if (lines.length > MAX_LINES) {
    lines.length = MAX_LINES;
    lines[MAX_LINES - 1] = [...lines[MAX_LINES - 1].slice(0, COLUMNS - 1), "…"];
  }
  return lines.map((row) => row.join(""));
}

function escapeXml(text) {
  return text.replace(/[^\u{9}\u{A}\u{D}\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
    .replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

function renderPng(statement) {
  const lines = wrap(statement);
  const firstBaseline = 361 - (lines.length - 1) * 28;
  const text = lines.map((line, index) =>
    `<text x="120" y="${firstBaseline + index * 56}">${escapeXml(line)}</text>`).join("");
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
