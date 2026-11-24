"use strict";

const { send, fail, allowMethods } = require("./http");
const { allowPublicRead } = require("./public-read");
const store = require("./store");
const data = require("./supabase-data");
const { spotterIdentity } = require("./auth");
const { day, parseOptions } = require("./engagement");
const { SPOTTERS, union } = require("./reactions");

module.exports = async (req, res) => {
  if (!allowMethods(req, res, ["GET"])) return;
  const { period, limit, error } = parseOptions(req, ["week", "all"], "all", 20);
  if (error) return fail(res, 400, error);
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  if (!await allowPublicRead(req, res, "rankings")) return;
  if (data.enabled) {
    const rows = await data.rankedSpotters(period, day(), limit);
    const items = await Promise.all(rows.map(async ({ id, points }) => ({ ...await spotterIdentity(id), points })));
    return send(res, 200, { items });
  }
  let key = SPOTTERS + "all";
  if (period === "week") {
    const today = day();
    const keys = Array.from({ length: 7 }, (_, i) => SPOTTERS + (today - i));
    key = await union(`spotters:${today}`, keys, keys.map(() => 1));
  }
  const items = [];
  const size = 20;
  for (let start = 0; items.length < limit; start += size) {
    const rows = await store.redis("ZREVRANGE", key, start, start + size - 1, "WITHSCORES");
    const ids = rows.filter((_, i) => i % 2 === 0);
    const identities = await Promise.all(ids.map(spotterIdentity));
    for (const [i, identity] of identities.entries()) {
      items.push({ ...identity, points: Number(rows[i * 2 + 1]) });
      if (items.length === limit) break;
    }
    if (ids.length < size) break;
  }
  send(res, 200, { items });
};
