"use strict";

const backend = process.env.DATA_BACKEND || "redis";
if (!["redis", "supabase"].includes(backend)) throw new Error("Invalid DATA_BACKEND");
const enabled = backend === "supabase";
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
let client;

function configured() {
  return Boolean(url && key);
}

function connection() {
  if (!configured()) throw new Error("Supabase is not configured");
  if (!client) {
    const { createClient } = require("@supabase/supabase-js");
    client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (url, init) => fetch(url, { ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) }) }
    });
  }
  return client;
}

async function result(query) {
  const { data, error } = await query;
  if (error) throw new Error("Supabase storage request failed", { cause: error.code });
  return data;
}

function table(name) {
  return connection().from(name);
}

function rpc(name, args) {
  return result(connection().rpc(name, args));
}

function problemRow(dedupeKey, { id, text, source, spottedBy, userId, submissionId }) {
  return { id, text, source, dedupe_key: dedupeKey, spotted_by: spottedBy ?? null,
    user_id: userId ?? null, submission_id: submissionId ?? null };
}

function problemFromRow(row) {
  if (!row) return null;
  const { id, text, source, spotted_by, user_id, submission_id } = row;
  return { id, text, source, ...(spotted_by && { spottedBy: spotted_by }),
    ...(user_id && { userId: user_id }), ...(submission_id && { submissionId: submission_id }) };
}

function saveProblem(key, record) {
  return rpc("save_problem", { card: problemRow(key, record) });
}

function reserveGeneration(id, requested, target, dailyCap, deadline) {
  return rpc("reserve_generation_slots", { reservation_id: id, requested, pool_target: target,
    daily_cap: dailyCap, deadline: new Date(deadline).toISOString() });
}

function saveGeneratedProblem(reservationId, key, record) {
  return rpc("save_reserved_problem", { reservation_id: reservationId, card: problemRow(key, record) });
}

function releaseGeneration(id) {
  return result(table("generation_reservations").delete().eq("id", id));
}

async function findProblem(key) {
  return problemFromRow(await result(table("problems").select().eq("dedupe_key", key).maybeSingle()));
}

async function findProblems(ids) {
  return (await result(table("problems").select().in("id", ids))).map(problemFromRow);
}

async function sampleProblems(source, count) {
  return (await rpc("sample_problems", { pool_source: source, sample_size: count })).map(problemFromRow);
}

async function countProblems() {
  const { count, error } = await table("problems").select("id", { count: "exact", head: true });
  if (error) throw new Error("Supabase problem count failed", { cause: error.code });
  return count;
}

function submissionRow({ id, text, status, reason, problem, showFirstName, userId, createdAt }) {
  return { id, text, status, reason, problem, show_first_name: showFirstName ?? false,
    user_id: userId, created_at: createdAt };
}

function saveSubmission(record) {
  return result(table("submissions").insert(submissionRow(record)));
}

async function upsertUser(id, { provider, name, givenName }) {
  await result(table("users").upsert({ id, provider, provider_name: name || "",
    provider_first_name: provider === "google" ? givenName || "" : null, created_at: new Date().toISOString() },
  { onConflict: "id", ignoreDuplicates: true }));
  if (provider === "email" && name) {
    await result(table("users").update({ provider_name: name }).eq("id", id)
      .or("provider_name.is.null,provider_name.eq."));
  }
  if (provider === "google") await result(table("users").update({ provider_first_name: givenName || "" }).eq("id", id));
}

async function readUser(id) {
  const row = await result(table("users").select().eq("id", id).maybeSingle());
  if (!row) return null;
  return {
    provider: row.provider, providerName: row.provider_name, providerGivenName: row.provider_first_name,
    profile: JSON.stringify({ name: row.profile_name, country: row.country, gender: row.gender,
      role: row.role, industries: row.industries }),
    showFirstName: row.show_first_name ? "1" : "0",
    anonymousSpotter: row.anonymous_spotter ? "1" : "0"
  };
}

function saveProfile(id, { name, country, gender, role, industries }) {
  return result(table("users").update({ profile_name: name, country, gender, role, industries,
    profile_seen: true }).eq("id", id));
}

async function spotterFields(id) {
  const row = await result(table("users").select("provider_first_name,anonymous_spotter").eq("id", id).maybeSingle());
  return [row?.provider_first_name, row?.anonymous_spotter ? "1" : "0"];
}

function savePreference(id, preference, value) {
  const column = { showFirstName: "show_first_name", anonymousSpotter: "anonymous_spotter" }[preference];
  if (!column) throw new Error("Unknown user preference");
  return result(table("users").update({ [column]: value }).eq("id", id));
}

async function readReactionRows(ids) {
  const rows = await result(table("problem_reactions").select().in("problem_id", ids));
  const byId = new Map(rows.map((row) => [row.problem_id, row]));
  return ids.map((id) => {
    const row = byId.get(id);
    return row ? [row.legacy_same_here_count, row.legacy_like_count, row.same_here_count, row.like_count,
      row.repost_count, row.weighted_score] : [0, 0, 0, 0, 0, 0];
  });
}

function recordReaction(id, reaction, browserId, today, weight, rankingWeight, spotter) {
  return rpc("record_problem_reaction", { card_id: id, reaction_type: reaction, voter_id: browserId,
    vote_day: today, reaction_weight: weight, ranking_weight: rankingWeight, spotter_id: spotter || null });
}

async function rankedProblems(period, today, previousDayWeight, start, size) {
  const rows = await rpc("rank_problems", { ranking_period: period, today, previous_day_weight: previousDayWeight,
    start_at: start, page_size: size });
  return rows.flatMap(({ id, score }) => [id, score]);
}

function rankedSpotters(period, today, limit) {
  return rpc("rank_spotters", { ranking_period: period, today, max_rows: limit });
}

function commentFromRow({ id, body, created_at, user_id }) {
  return { id, body, createdAt: created_at, userId: user_id };
}

// Newest visible comments for a card, returned oldest first.
async function listComments(problemId, limit = 50) {
  const rows = await result(table("comments").select("id,body,created_at,user_id").eq("problem_id", problemId)
    .eq("deleted", false).lt("report_count", 3).order("created_at", { ascending: false }).limit(limit));
  return rows.reverse().map(commentFromRow);
}

async function countComments(ids) {
  const counts = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const { problem_id, total } of await rpc("count_comments", { problem_ids: ids })) counts[problem_id] = Number(total);
  return counts;
}

async function insertComment(problemId, userId, body) {
  return commentFromRow(await result(table("comments").insert({ problem_id: problemId, user_id: userId, body })
    .select("id,body,created_at,user_id").single()));
}

// Only the author can delete; returns whether a comment was deleted.
async function softDeleteComment(id, userId) {
  const rows = await result(table("comments").update({ deleted: true }).eq("id", id).eq("user_id", userId)
    .eq("deleted", false).select("id"));
  return rows.length > 0;
}

function reportComment(id, reporter) {
  return rpc("report_comment", { target_id: id, reporter_id: reporter });
}

// Names for comment authors: profile name (or the provider name) and the anonymous preference.
async function commentAuthors(userIds) {
  if (!userIds.length) return new Map();
  const rows = await result(table("users").select("id,profile_name,provider_name,anonymous_spotter").in("id", userIds));
  return new Map(rows.map((row) => [row.id, { name: row.profile_name || row.provider_name, anonymous: row.anonymous_spotter }]));
}

module.exports = {
  enabled, configured, table, result, rpc, problemRow, submissionRow, saveProblem, findProblem, findProblems,
  reserveGeneration, saveGeneratedProblem, releaseGeneration,
  sampleProblems, countProblems, saveSubmission, upsertUser, readUser, saveProfile, spotterFields, savePreference,
  readReactionRows, recordReaction, rankedProblems, rankedSpotters,
  listComments, countComments, insertComment, softDeleteComment, reportComment, commentAuthors
};
