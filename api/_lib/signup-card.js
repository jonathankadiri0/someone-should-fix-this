"use strict";

const store = require("./store");
const { BROWSER_ID, day } = require("./engagement");

const EVENTS = ["signup_card_shown", "signup_card_dismissed", "signup_from_card"];
const SOURCES = ["google", "github", "email"];
const PREFIX = "stats:signup-card:";
const LOG_EVENT = `
local function count(event, field)
  if redis.call("HSETNX", KEYS[1], event, 1) == 1 then
    redis.call("HINCRBY", KEYS[2], field, 1)
  end
end
count("signup_card_shown", "signup_card_shown")
count(ARGV[1], ARGV[2])
redis.call("EXPIRE", KEYS[1], 30 * 86400)
redis.call("EXPIRE", KEYS[2], 8 * 86400)
`;

function validPrompt(prompt) {
  if (typeof prompt !== "string") return false;
  const [id, milestone, extra] = prompt.split(".");
  return BROWSER_ID.test(id) && ["5", "8", "25"].includes(milestone) && extra === undefined;
}

function log(prompt, event, source) {
  return store.redis("EVAL", LOG_EVENT, 2, `${PREFIX}prompt:${prompt.toLowerCase()}`, `${PREFIX}${day()}`,
    event, source ? `${event}:${source}` : event);
}

async function completed(path, source) {
  const url = new URL(path, "https://same.invalid");
  const prompt = url.searchParams.get("signup_card");
  if (!validPrompt(prompt)) return path;
  await log(prompt, "signup_from_card", source).catch(() => {});
  url.searchParams.delete("signup_card");
  return url.pathname + url.search + url.hash;
}

async function totals() {
  const rows = await Promise.all(Array.from({ length: 7 }, (_, offset) => store.redis("HGETALL", `${PREFIX}${day() - offset}`)));
  const fields = [...EVENTS.slice(0, 2), ...SOURCES.map((source) => `signup_from_card:${source}`)];
  function sum(days) {
    const counts = Object.fromEntries(fields.map((field) => [field, 0]));
    for (const row of days) {
      for (let i = 0; i < (row?.length || 0); i += 2) {
        if (Object.hasOwn(counts, row[i])) counts[row[i]] += Number(row[i + 1]);
      }
    }
    counts.signup_from_card = SOURCES.reduce((n, source) => n + counts[`signup_from_card:${source}`], 0);
    counts.conversion = counts.signup_card_shown ? counts.signup_from_card / counts.signup_card_shown : null;
    return counts;
  }
  return { today: sum(rows.slice(0, 1)), week: sum(rows) };
}

module.exports = { EVENTS, validPrompt, log, completed, totals };
