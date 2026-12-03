"use strict";

const crypto = require("crypto");

const { send, fail, allowMethods, handler } = require("./_lib/http");
const { allowPublicRead } = require("./_lib/public-read");
const store = require("./_lib/store");
const data = require("./_lib/supabase-data");
const ai = require("./_lib/ai");
const problems = require("./_lib/problems");

const COMMUNITY_SHARE = 0.3;
const DEFAULT_POOL_TARGET = 180;
const DEFAULT_DEADLINE_MS = 8000;
const MIN_CHECK_MS = 1500;

const LEASE_MARGIN_MS = 30000;

// Atomically reserves up to ARGV[1] slots, bounded by room under the pool target (less slots leased to requests
// still in flight) and by what is left of today's cap. Each lease is a "<id>:<slots>" member of a sorted set, scored
// by its expiry time, so a request that never releases only holds its slots until the lease expires.
// Only reserved slots are counted against the cap.
const RESERVE = `
redis.call("ZREMRANGEBYSCORE", KEYS[2], "-inf", ARGV[4])
local held = 0
for _, lease in ipairs(redis.call("ZRANGE", KEYS[2], 0, -1)) do
  held = held + tonumber(string.match(lease, ":(%d+)$"))
end
local room = tonumber(ARGV[2]) - redis.call("HLEN", KEYS[1]) - held
local left = tonumber(ARGV[3]) - tonumber(redis.call("GET", KEYS[3]) or "0")
local n = math.min(tonumber(ARGV[1]), room, left)
if n < 1 then return 0 end
redis.call("ZADD", KEYS[2], ARGV[5], ARGV[6] .. ":" .. n)
if redis.call("PTTL", KEYS[2]) < tonumber(ARGV[7]) then redis.call("PEXPIRE", KEYS[2], ARGV[7]) end
if redis.call("INCRBY", KEYS[3], n) == n then redis.call("EXPIRE", KEYS[3], 172800) end
return n`;

async function randomFrom(source, count) {
  if (!store.configured() || count < 1) return [];
  try {
    if (data.enabled) return (await data.sampleProblems(source, count)).map(problems.publicProblem);
    const flat = (await store.redis("HRANDFIELD", problems.POOLS[source], count, "WITHVALUES")) || [];
    const list = [];
    for (let i = 1; i < flat.length; i += 2) list.push(problems.toProblem(flat[i], source));
    return list;
  } catch (error) {
    console.error(error);
    return [];
  }
}

// Generated problems pass the same pre-checks and AI check as submissions; only approved ones are kept.
// Tops the generated pool up to GENERATION_POOL_TARGET, at most GENERATION_DAILY_CAP candidates per UTC day,
// within GENERATION_DEADLINE_MS for generation and the AI check together.
async function generate(wanted) {
  const dailyCap = Number(process.env.GENERATION_DAILY_CAP || 0);
  const target = Number(process.env.GENERATION_POOL_TARGET || DEFAULT_POOL_TARGET);
  const budget = Number(process.env.GENERATION_DEADLINE_MS || DEFAULT_DEADLINE_MS);
  if (!Number.isSafeInteger(dailyCap) || dailyCap < 1 || !Number.isSafeInteger(target) || target < 1) return [];
  if (!Number.isSafeInteger(budget) || budget < 1) return [];
  if (!ai.configured() || !store.configured() || wanted < 1) return [];
  const deadline = Date.now() + budget;
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, budget, []); });
  try {
    return await Promise.race([topUp(wanted, target, dailyCap, deadline), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function topUp(wanted, target, dailyCap, deadline) {
  const day = new Date().toISOString().slice(0, 10);
  const lease = crypto.randomUUID();
  let allowed = 0;
  try {
    if (data.enabled) {
      allowed = await data.reserveGeneration(lease, wanted, target, dailyCap, deadline);
    } else {
      const leaseMs = deadline - Date.now() + LEASE_MARGIN_MS;
      allowed = Number(await store.redis("EVAL", RESERVE, 3, problems.POOLS.generated, "gen:leases", `gen:day:${day}`,
        wanted, target, dailyCap, Date.now(), Date.now() + leaseMs, lease, leaseMs)) || 0;
    }
    if (allowed < 1) return [];

    const avoid = (await randomFrom("generated", 15)).map((p) => p.text);
    const keys = new Set();
    const candidates = [];
    for (const raw of (await ai.generateProblems(allowed, avoid, deadline - Date.now())).slice(0, allowed)) {
      const text = problems.normalize(raw);
      const key = problems.dedupeKey(text);
      if (problems.precheck(text) || problems.generatedStyleIssue(text) || keys.has(key)) continue;
      keys.add(key);
      if (Date.now() >= deadline) return [];
      if (!(await problems.findExisting(text))) candidates.push(text);
    }
    if (!candidates.length || deadline - Date.now() < MIN_CHECK_MS) return [];
    const verdicts = await ai.checkProblems(candidates, deadline - Date.now());
    const approved = [];
    for (let i = 0; i < candidates.length; i += 1) {
      if (!verdicts[i].valid || Date.now() >= deadline) continue;
      const problem = problems.toProblem(candidates[i], "generated");
      const saved = data.enabled ? await data.saveGeneratedProblem(lease, problems.dedupeKey(problem.text), problem) :
        await problems.save(problem);
      if (saved) approved.push(problem);
    }
    return approved;
  } catch (error) {
    console.error(error);
    return [];
  } finally {
    if (allowed > 0) {
      const release = data.enabled ? data.releaseGeneration(lease) : store.redis("ZREM", "gen:leases", `${lease}:${allowed}`);
      await release.catch(console.error);
    }
  }
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET"])) return;
  if (!await allowPublicRead(req, res, "feed")) return;
  const query = new URL(req.url, "http://x").searchParams;
  if (query.has("id")) {
    const problem = await problems.findById(query.get("id"));
    if (!problem) return fail(res, 404, "not_found");
    return send(res, 200, { problem: problems.publicProblem(problem) });
  }
  const requested = Number.parseInt(query.get("count"), 10);
  const count = Number.isFinite(requested) ? Math.min(20, Math.max(1, requested)) : 10;

  const communityTarget = Math.round(count * COMMUNITY_SHARE);
  const [community, fresh] = await Promise.all([
    randomFrom("community", communityTarget),
    generate(count - communityTarget)
  ]);

  const batch = [];
  const seen = new Set();
  const add = (problem) => {
    if (batch.length < count && problem.text && !seen.has(problem.id)) {
      seen.add(problem.id);
      batch.push(problem);
    }
  };
  community.forEach(add);
  fresh.forEach(add);

  // Fallbacks keep the feed going when generation is capped, slow or down.
  if (batch.length < count) (await randomFrom("generated", (count - batch.length) * 2)).forEach(add);
  if (batch.length < count) (await randomFrom("community", (count - batch.length) * 2)).forEach(add);
  if (batch.length < count) shuffle([...problems.seedProblems]).forEach(add);

  const cards = await problems.withAttribution(batch).catch((error) => {
    console.error(error);
    return batch;
  });
  send(res, 200, { problems: shuffle(cards) });
});
