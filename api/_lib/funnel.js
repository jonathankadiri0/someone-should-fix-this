"use strict";

const store = require("./store");
const { day } = require("./engagement");

// Owner stats: how far visitors get, counted as unique browsers per day (HyperLogLog, no ids kept).
const PREFIX = "stats:funnel:";
const DEPTHS = [1, 2, 3, 8, 15];
const STEPS = [...DEPTHS.map((depth) => `seen${depth}`), "pay", "ask", "ask_email", "followed", "built"];
const RETENTION = 8 * 86400;

async function reach(steps, member) {
  const today = day();
  await store.redis("EVAL", `
    for _, key in ipairs(KEYS) do
      redis.call("PFADD", key, ARGV[1])
      redis.call("EXPIRE", key, ARGV[2])
    end
    return 1
  `, steps.length, ...steps.map((step) => `${PREFIX}${today}:${step}`), member, RETENTION);
}

// Stats must never break browsing, voting or signing in.
function track(steps, member) {
  if (!steps.length) return Promise.resolve();
  return reach(steps, member).catch((error) => console.error("Funnel count failed", error.message));
}

const depthSteps = (seen) => DEPTHS.filter((depth) => Number(seen) >= depth).map((depth) => `seen${depth}`);

async function totals() {
  const today = day();
  const count = (step, days) => store.redis("PFCOUNT",
    ...Array.from({ length: days }, (_, offset) => `${PREFIX}${today - offset}:${step}`));
  const read = async (days) => Object.fromEntries(await Promise.all(
    STEPS.map(async (step) => [step, Number(await count(step, days))])));
  const [now, week] = await Promise.all([read(1), read(7)]);
  return { today: now, week };
}

module.exports = { track, depthSteps, totals };
