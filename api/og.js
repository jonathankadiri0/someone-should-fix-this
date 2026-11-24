"use strict";

const { allowMethods, fail, handler } = require("./_lib/http");
const { findById } = require("./_lib/problems");

function div(style, children) {
  return { type: "div", props: { style: { display: "flex", ...style }, children } };
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET", "HEAD"])) return;
  const id = new URL(req.url, "http://x").searchParams.get("id");
  const problem = await findById(id);
  if (!problem) return fail(res, 404, "problem_not_found");

  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "public, max-age=300");
  if (req.method === "HEAD") return res.end();
  const { ImageResponse } = await import("@vercel/og");
  const image = new ImageResponse(div({
    width: "100%", height: "100%", padding: 64, flexDirection: "column",
    backgroundColor: "#faf9f6", color: "#20221f"
  }, [
    div({ color: "#345c48", fontSize: 30, marginBottom: 24 }, "Someone Should Fix This"),
    div({
      flex: 1, alignItems: "center", border: "2px solid #e4e4dd", borderRadius: 24,
      padding: 48, backgroundColor: "#ffffff", fontSize: problem.text.length > 140 ? 50 : 62,
      lineHeight: 1.2, overflowWrap: "break-word"
    }, problem.text)
  ]), { width: 1200, height: 630 });
  res.end(Buffer.from(await image.arrayBuffer()));
});
