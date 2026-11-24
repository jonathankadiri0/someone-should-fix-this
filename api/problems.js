"use strict";

const { send, allowMethods, handler } = require("./_lib/http");
const { allowPublicRead } = require("./_lib/public-read");
const store = require("./_lib/store");
const ai = require("./_lib/ai");
const problems = require("./_lib/problems");

const COMMUNITY_SHARE = 0.3;
const DEFAULT_POOL_TARGET = 180;
const DEFAULT_DEADLINE_MS = 8000;
const MIN_CHECK_MS = 1500;

// Atomically reserves up to ARGV[1] slots: bounded by room under the pool target (minus other requests' in-flight
// slots) and by what is left of today's cap. Only reserved slots are counted against the cap.
const RESERVE = `
local room = tonumber(ARGV[2]) - redis.call("HLEN", KEYS[1]) - math.max(0, tonumber(redis.call("GET", KEYS[2]) or "0"))
local left = tonumber(ARGV[3]) - tonumber(redis.call("GET", KEYS[3]) or "0")
local n = math.min(tonumber(ARGV[1]), room, left)
if n < 1 then return 0 end
redis.call("INCRBY", KEYS[2], n)
redis.call("EXPIRE", KEYS[2], 60)
if redis.call("INCRBY", KEYS[3], n) == n then redis.call("EXPIRE", KEYS[3], 172800) end
return n`;
const RELEASE = `if redis.call("DECRBY", KEYS[1], ARGV[1]) <= 0 then redis.call("DEL", KEYS[1]) end`;

async function randomFrom(source, count) {
  if (!store.configured() || count < 1) return [];
  try {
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
  if (!Number.isSafeInteger(dailyCap) || dailyCap < 1 || !Number.isSafeInteger(target) || target < 1) return [];
  if (!ai.configured() || !store.configured() || wanted < 1) return [];
  const deadline = Date.now() + Number(process.env.GENERATION_DEADLINE_MS || DEFAULT_DEADLINE_MS);
  const day = new Date().toISOString().slice(0, 10);
  let allowed = 0;
  try {
    allowed = Number(await store.redis("EVAL", RESERVE, 3, problems.POOLS.generated, "gen:inflight", `gen:day:${day}`,
      wanted, target, dailyCap)) || 0;
    if (allowed < 1) return [];

    const avoid = (await randomFrom("generated", 15)).map((p) => p.text);
    const keys = new Set();
    const candidates = [];
    for (const raw of (await ai.generateProblems(allowed, avoid, deadline - Date.now())).slice(0, allowed)) {
      const text = problems.normalize(raw);
      const key = problems.dedupeKey(text);
      if (problems.precheck(text) || problems.generatedStyleIssue(text) || keys.has(key)) continue;
      keys.add(key);
      if (!(await problems.findExisting(text))) candidates.push(text);
    }
    if (!candidates.length || deadline - Date.now() < MIN_CHECK_MS) return [];
    const verdicts = await ai.checkProblems(candidates, deadline - Date.now());
    const approved = [];
    for (let i = 0; i < candidates.length; i += 1) {
      if (!verdicts[i].valid) continue;
      const problem = problems.toProblem(candidates[i], "generated");
      if (await problems.save(problem)) approved.push(problem);
    }
    return approved;
  } catch (error) {
    console.error(error);
    return [];
  } finally {
    if (allowed > 0) await store.redis("EVAL", RELEASE, 1, "gen:inflight", allowed).catch(console.error);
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
  const requested = Number.parseInt(new URL(req.url, "http://x").searchParams.get("count"), 10);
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
