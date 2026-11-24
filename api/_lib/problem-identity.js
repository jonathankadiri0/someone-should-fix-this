"use strict";

const crypto = require("node:crypto");

const ID_PATTERN = /^[0-9a-f]{16}$/;

function clean(text) {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}

// Comparison form: case, punctuation, spacing and a leading "Placeholder:" are ignored.
function dedupeKey(text) {
  return clean(text).toLowerCase().replace(/^placeholder:\s*/, "")
    .replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
}

function problemId(text) {
  return crypto.createHash("sha256").update(dedupeKey(text)).digest("hex").slice(0, 16);
}

module.exports = { ID_PATTERN, clean, dedupeKey, problemId };
