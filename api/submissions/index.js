"use strict";

const crypto = require("node:crypto");
const { send, fail, allowMethods, checkMutation, readJsonOrFail, handler } = require("../_lib/http");
const store = require("../_lib/store");
const data = require("../_lib/supabase-data");
const auth = require("../_lib/auth");
const ai = require("../_lib/ai");
const problems = require("../_lib/problems");
const { DAY_MS } = require("../_lib/engagement");

const PER_HOUR = Number.parseInt(process.env.SUBMISSIONS_PER_HOUR || "10", 10);

// Only offers wording that would really go through: it has to pass the same checks as a submission.
// The rejection still stands if this fails, so problems here never reach the reader.
// Writing and checking a suggestion counts once towards the daily cap.
async function checkedSuggestion(original, reason, dailyCap) {
  try {
    if (!ai.FIXABLE_CODES.includes(reason)) return null;
    if (!(await store.underLimit("submission-checks", dailyCap, DAY_MS / 1000))) return null;
    const candidates = [];
    for (const suggestion of await ai.suggestProblems(original, reason, 6000)) {
      const text = problems.normalize(suggestion);
      if (problems.precheck(text) || problems.wordCount(text) > ai.SHORTEN_OVER_WORDS + 4) continue;
      if (problems.dedupeKey(text) === problems.dedupeKey(original) || await problems.findExisting(text)) continue;
      candidates.push(text);
    }
    if (!candidates.length) return null;
    const verdicts = await ai.checkProblems(candidates, 5000);
    return candidates.find((_, i) => verdicts[i].valid) || null;
  } catch (error) {
    console.error(error);
    return null;
  }
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const user = await auth.currentUser(req);
  if (!user) return fail(res, 401, "not_signed_in");
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  if ((body.accountId !== undefined || body.showFirstName !== undefined) && body.accountId !== auth.publicUser(user).id) {
    return fail(res, 409, "account_changed");
  }
  if (!user.profileComplete) return fail(res, 403, "profile_incomplete");
  if (body.showFirstName !== undefined && typeof body.showFirstName !== "boolean") {
    return fail(res, 400, "invalid_attribution");
  }
  const showFirstName = Boolean(user.attributionName) && body.showFirstName === true;

  const text = problems.clean(body.text);
  if (text.length < problems.MIN_LENGTH || text.length > problems.MAX_LENGTH) return fail(res, 400, "invalid_text");
  if (!(await store.underLimit(`submit:${user.id}`, PER_HOUR, 3600))) return fail(res, 429, "rate_limited");

  const id = crypto.randomUUID();
  let reason = problems.precheck(text);
  let problem = null;
  let suggestion = null;
  let published = problems.normalize(text);
  if (!reason) {
    const existing = await problems.findExisting(text);
    if (existing) {
      reason = "duplicate";
      problem = problems.publicProblem(existing);
    }
  }
  if (!reason) {
    const dailyCap = Number(process.env.SUBMISSION_CHECK_DAILY_CAP ?? 1000);
    if (!Number.isSafeInteger(dailyCap) || dailyCap < 1 || !ai.configured()) {
      return fail(res, 503, "check_unavailable");
    }
    try {
      if (!(await store.underLimit("submission-checks", dailyCap, DAY_MS / 1000))) {
        const retryAfter = Math.ceil((DAY_MS - (Date.now() % DAY_MS)) / 1000);
        res.setHeader("Retry-After", retryAfter);
        return send(res, 503, { error: "daily_limit_reached", retryAfter });
      }
      const [verdict] = await ai.checkProblems([text], 14000);
      reason = verdict.reason;
      if (reason) suggestion = await checkedSuggestion(text, reason, dailyCap);
      if (!reason && problems.wordCount(text) > ai.SHORTEN_OVER_WORDS) {
        published = problems.acceptShortened(text, verdict.shortened) || published;
      }
    } catch (error) {
      console.error(error);
      return fail(res, 503, "check_unavailable");
    }
  }
  if (!reason) {
    const shorterDuplicate = published !== problems.normalize(text) && await problems.findExisting(published);
    if (shorterDuplicate) {
      reason = "duplicate";
      problem = problems.publicProblem(shorterDuplicate);
    }
  }
  if (!reason) {
    problem = problems.toProblem(published, "community");
    if (showFirstName) problem.spottedBy = user.attributionName;
    if (!(await problems.save(problem, { userId: user.id, submissionId: id }))) {
      const existing = await problems.findExisting(problem.text);
      reason = "duplicate";
      problem = problems.publicProblem(existing);
    }
  }

  const shortened = !reason && published !== problems.normalize(text);
  const result = { status: reason ? "rejected" : "approved", reason: reason || null, problem, ...(shortened ? { shortened: true } : {}) };
  const record = { id, text, ...result, showFirstName, userId: user.id, createdAt: new Date().toISOString() };
  if (data.enabled) await data.saveSubmission(record);
  else {
    await store.redis("SET", `submission:${id}`, JSON.stringify(record));
    await store.redis("LPUSH", `submissions:user:${user.id}`, id);
    await store.redis("LTRIM", `submissions:user:${user.id}`, 0, 99);
  }
  if (user.attributionName && body.showFirstName !== undefined && showFirstName !== user.preferences.showFirstName) {
    await auth.savePreference(user.id, "showFirstName", showFirstName);
  }
  send(res, 200, suggestion ? { ...result, suggestion } : result);
});
