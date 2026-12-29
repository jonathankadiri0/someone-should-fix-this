"use strict";

const crypto = require("node:crypto");
const store = require("./store");
const data = require("./supabase-data");

const REDIS_SUBS_KEY = "email:subscribers";
const REDIS_BY_EMAIL = "email:sub:email:";
const REDIS_BY_USER = "email:sub:user:";
const REDIS_BY_UNSUB = "email:sub:unsub:";
const REDIS_BY_CONFIRM = "email:sub:confirm:";
const REDIS_WEEKLY_CFG = "email:weekly:config:";
const REDIS_STATS = "email:stats";
const REDIS_RESEND_MAP = "email:resend:";

function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 &&
    /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email)
    ? email : null;
}

function validTimezone(tz) {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function makeToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    userId: row.user_id ?? row.userId ?? null,
    subscribedWeekly: Boolean(row.subscribed_weekly ?? row.subscribedWeekly),
    subscribedStreak: Boolean(row.subscribed_streak ?? row.subscribedStreak),
    confirmed: Boolean(row.confirmed),
    confirmToken: row.confirm_token ?? row.confirmToken ?? null,
    confirmExpiresAt: row.confirm_expires_at ?? row.confirmExpiresAt ?? null,
    unsubscribeToken: row.unsubscribe_token ?? row.unsubscribeToken,
    timezone: row.timezone ?? null,
    lastStreakEmailDate: row.last_streak_email_date ?? row.lastStreakEmailDate ?? null,
    consentGivenAt: row.consent_given_at ?? row.consentGivenAt ?? null,
    createdAt: row.created_at ?? row.createdAt ?? null,
    updatedAt: row.updated_at ?? row.updatedAt ?? null
  };
}

async function saveUserTimezone(userId, timezone) {
  if (!userId || !validTimezone(timezone)) return;
  if (data.enabled) {
    await data.result(data.table("users").update({ timezone }).eq("id", userId));
    await data.result(data.table("subscribers").update({ timezone, updated_at: new Date().toISOString() }).eq("user_id", userId));
    return;
  }
  await store.redis("HSET", `user:${userId}`, "timezone", timezone);
  const sub = await getSubscriberByUserId(userId);
  if (sub) {
    sub.timezone = timezone;
    sub.updatedAt = new Date().toISOString();
    await saveRedisSubscriber(sub);
  }
}

async function getUserTimezone(userId) {
  if (!userId) return null;
  if (data.enabled) {
    const row = await data.result(data.table("users").select("timezone").eq("id", userId).maybeSingle());
    return row?.timezone || null;
  }
  return (await store.redis("HGET", `user:${userId}`, "timezone")) || null;
}

async function saveRedisSubscriber(sub) {
  await store.redis("HSET", REDIS_SUBS_KEY, sub.id, JSON.stringify(sub));
  await store.redis("SET", `${REDIS_BY_EMAIL}${sub.email}`, sub.id);
  if (sub.userId) await store.redis("SET", `${REDIS_BY_USER}${sub.userId}`, sub.id);
  if (sub.unsubscribeToken) await store.redis("SET", `${REDIS_BY_UNSUB}${sub.unsubscribeToken}`, sub.id);
  if (sub.confirmToken) await store.redis("SET", `${REDIS_BY_CONFIRM}${sub.confirmToken}`, sub.id);
  return sub;
}

async function readRedisSubscriberById(id) {
  if (!id) return null;
  const raw = await store.redis("HGET", REDIS_SUBS_KEY, id);
  if (!raw) return null;
  try { return fromRow(JSON.parse(raw)); } catch { return null; }
}

async function getSubscriberById(id) {
  if (!id) return null;
  if (data.enabled) return fromRow(await data.result(data.table("subscribers").select().eq("id", id).maybeSingle()));
  return readRedisSubscriberById(id);
}

async function getSubscriberByEmail(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  if (data.enabled) {
    const row = await data.result(data.table("subscribers").select().eq("email", normalized).maybeSingle());
    return fromRow(row);
  }
  const id = await store.redis("GET", `${REDIS_BY_EMAIL}${normalized}`);
  return readRedisSubscriberById(id);
}

async function getSubscriberByUserId(userId) {
  if (!userId) return null;
  if (data.enabled) {
    const row = await data.result(data.table("subscribers").select().eq("user_id", userId).maybeSingle());
    return fromRow(row);
  }
  const id = await store.redis("GET", `${REDIS_BY_USER}${userId}`);
  return readRedisSubscriberById(id);
}

async function getSubscriberByToken(token) {
  if (typeof token !== "string" || token.length < 16 || token.length > 128) return null;
  if (data.enabled) {
    const row = await data.result(data.table("subscribers").select().eq("unsubscribe_token", token).maybeSingle());
    return fromRow(row);
  }
  const id = await store.redis("GET", `${REDIS_BY_UNSUB}${token}`);
  return readRedisSubscriberById(id);
}

async function getSubscriberByConfirmToken(token) {
  if (typeof token !== "string" || token.length < 16 || token.length > 128) return null;
  if (data.enabled) {
    const row = await data.result(data.table("subscribers").select().eq("confirm_token", token).maybeSingle());
    return fromRow(row);
  }
  const id = await store.redis("GET", `${REDIS_BY_CONFIRM}${token}`);
  return readRedisSubscriberById(id);
}

async function upsertSubscriber(input) {
  const email = input.email ? normalizeEmail(input.email) : null;
  const now = new Date().toISOString();
  let existing = input.userId ? await getSubscriberByUserId(input.userId) : null;
  if (!existing && email) existing = await getSubscriberByEmail(email);

  const finalEmail = email || existing?.email;
  if (!finalEmail) throw new Error("email_required");

  const merged = {
    id: existing?.id || crypto.randomUUID(),
    email: finalEmail,
    userId: input.userId !== undefined ? input.userId : (existing?.userId ?? null),
    subscribedWeekly: input.subscribedWeekly !== undefined ? Boolean(input.subscribedWeekly) : Boolean(existing?.subscribedWeekly),
    subscribedStreak: input.subscribedStreak !== undefined ? Boolean(input.subscribedStreak) : Boolean(existing?.subscribedStreak),
    confirmed: input.confirmed !== undefined ? Boolean(input.confirmed) : Boolean(existing?.confirmed),
    confirmToken: input.confirmToken !== undefined ? input.confirmToken : (existing?.confirmToken ?? null),
    confirmExpiresAt: input.confirmExpiresAt !== undefined ? input.confirmExpiresAt : (existing?.confirmExpiresAt ?? null),
    unsubscribeToken: existing?.unsubscribeToken || makeToken(),
    timezone: validTimezone(input.timezone) ? input.timezone : (existing?.timezone ?? null),
    lastStreakEmailDate: existing?.lastStreakEmailDate ?? null,
    consentGivenAt: input.consentGivenAt || existing?.consentGivenAt || null,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  if (data.enabled) {
    const row = {
      id: merged.id,
      email: merged.email,
      user_id: merged.userId,
      subscribed_weekly: merged.subscribedWeekly,
      subscribed_streak: merged.subscribedStreak,
      confirmed: merged.confirmed,
      confirm_token: merged.confirmToken,
      confirm_expires_at: merged.confirmExpiresAt,
      unsubscribe_token: merged.unsubscribeToken,
      timezone: merged.timezone,
      last_streak_email_date: merged.lastStreakEmailDate,
      consent_given_at: merged.consentGivenAt,
      updated_at: merged.updatedAt
    };
    if (existing) {
      const updated = await data.result(data.table("subscribers").update(row).eq("id", existing.id).select().single());
      return fromRow(updated);
    }
    const inserted = await data.result(data.table("subscribers").insert({ ...row, created_at: merged.createdAt }).select().single());
    return fromRow(inserted);
  }

  if (existing && existing.email !== merged.email) {
    await store.redis("DEL", `${REDIS_BY_EMAIL}${existing.email}`);
  }
  if (existing?.confirmToken && existing.confirmToken !== merged.confirmToken) {
    await store.redis("DEL", `${REDIS_BY_CONFIRM}${existing.confirmToken}`);
  }
  return saveRedisSubscriber(merged);
}

async function confirmSubscriberByToken(token) {
  const sub = await getSubscriberByConfirmToken(token);
  if (!sub) return { ok: false, alreadyConfirmed: false, subscriber: null };
  if (sub.confirmExpiresAt && Date.parse(sub.confirmExpiresAt) < Date.now()) {
    return { ok: false, alreadyConfirmed: false, subscriber: null };
  }
  const alreadyConfirmed = sub.confirmed && (sub.subscribedWeekly || sub.subscribedStreak);
  const nextWeekly = token.startsWith("wk_") || !sub.userId ? true : sub.subscribedWeekly;
  const now = new Date().toISOString();
  if (data.enabled) {
    const updated = await data.result(data.table("subscribers").update({
      confirmed: true,
      subscribed_weekly: nextWeekly,
      confirm_token: null,
      confirm_expires_at: null,
      consent_given_at: sub.consentGivenAt || now,
      updated_at: now
    }).eq("id", sub.id).select().single());
    return { ok: true, alreadyConfirmed, subscriber: fromRow(updated) };
  }
  await store.redis("DEL", `${REDIS_BY_CONFIRM}${token}`);
  const updated = await saveRedisSubscriber({
    ...sub,
    confirmed: true,
    subscribedWeekly: nextWeekly,
    confirmToken: null,
    confirmExpiresAt: null,
    consentGivenAt: sub.consentGivenAt || now,
    updatedAt: now
  });
  return { ok: true, alreadyConfirmed, subscriber: updated };
}

async function updateSubscriberByToken(token, { subscribedWeekly, subscribedStreak }) {
  const sub = await getSubscriberByToken(token);
  if (!sub) return null;
  const now = new Date().toISOString();
  const nextWeekly = subscribedWeekly !== undefined ? Boolean(subscribedWeekly) : sub.subscribedWeekly;
  const nextStreak = subscribedStreak !== undefined ? Boolean(subscribedStreak) : sub.subscribedStreak;
  if (data.enabled) {
    const updated = await data.result(data.table("subscribers").update({
      subscribed_weekly: nextWeekly,
      subscribed_streak: nextStreak,
      updated_at: now
    }).eq("id", sub.id).select().single());
    return fromRow(updated);
  }
  return saveRedisSubscriber({
    ...sub,
    subscribedWeekly: nextWeekly,
    subscribedStreak: nextStreak,
    updatedAt: now
  });
}

async function listAllRedisSubscribers() {
  const values = await store.redis("HVALS", REDIS_SUBS_KEY);
  return (values || []).map((raw) => {
    try { return fromRow(JSON.parse(raw)); } catch { return null; }
  }).filter(Boolean);
}

async function paginateSupabase(buildQuery) {
  const pageSize = 1000;
  const all = [];
  for (let offset = 0; ; offset += pageSize) {
    const rows = await data.result(buildQuery().order("id", { ascending: true }).range(offset, offset + pageSize - 1));
    if (!rows || rows.length === 0) break;
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}

async function listConfirmedWeeklySubscribers() {
  if (data.enabled) {
    const rows = await paginateSupabase(() => data.table("subscribers").select()
      .eq("confirmed", true).eq("subscribed_weekly", true));
    return rows.map(fromRow);
  }
  return (await listAllRedisSubscribers()).filter((s) => s.confirmed && s.subscribedWeekly);
}

async function listConfirmedStreakSubscribers() {
  if (data.enabled) {
    const rows = await paginateSupabase(() => data.table("subscribers").select()
      .eq("confirmed", true).eq("subscribed_streak", true).not("user_id", "is", null));
    return rows.map(fromRow);
  }
  return (await listAllRedisSubscribers()).filter((s) => s.confirmed && s.subscribedStreak && s.userId);
}

async function markStreakEmailSent(subscriber, dateStr) {
  const now = new Date().toISOString();
  if (data.enabled) {
    await data.result(data.table("subscribers").update({
      last_streak_email_date: dateStr,
      updated_at: now
    }).eq("id", subscriber.id));
    return;
  }
  const latest = (await readRedisSubscriberById(subscriber.id)) || subscriber;
  await saveRedisSubscriber({ ...latest, lastStreakEmailDate: dateStr, updatedAt: now });
}

async function getWeeklyConfig(weekKey) {
  if (data.enabled) {
    const row = await data.result(data.table("weekly_digest_config").select().eq("week_key", weekKey).maybeSingle());
    return row ? {
      weekKey: row.week_key,
      featuredProblemId: row.featured_problem_id,
      sentAt: row.sent_at,
      sentCount: row.sent_count || 0
    } : null;
  }
  const raw = await store.redis("GET", `${REDIS_WEEKLY_CFG}${weekKey}`);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

async function saveWeeklyConfig(weekKey, patch) {
  const existing = (await getWeeklyConfig(weekKey)) || { weekKey, featuredProblemId: null, sentAt: null, sentCount: 0 };
  const next = {
    weekKey,
    featuredProblemId: patch.featuredProblemId !== undefined ? patch.featuredProblemId : existing.featuredProblemId,
    sentAt: patch.sentAt !== undefined ? patch.sentAt : existing.sentAt,
    sentCount: patch.sentCount !== undefined ? patch.sentCount : existing.sentCount
  };
  if (data.enabled) {
    await data.result(data.table("weekly_digest_config").upsert({
      week_key: next.weekKey,
      featured_problem_id: next.featuredProblemId,
      sent_at: next.sentAt,
      sent_count: next.sentCount,
      updated_at: new Date().toISOString()
    }, { onConflict: "week_key" }));
    return next;
  }
  await store.redis("SET", `${REDIS_WEEKLY_CFG}${weekKey}`, JSON.stringify(next), "EX", 90 * 86400);
  return next;
}

async function recordEmailEvent({ resendId = null, emailType = "weekly", subscriberId = null, campaignKey = null, eventType, metadata = null }) {
  if (data.enabled) {
    let resolvedType = emailType;
    let resolvedSub = subscriberId;
    if (resendId && !resolvedSub) {
      const sentRow = await data.result(data.table("email_events").select("email_type,subscriber_id,campaign_key")
        .eq("resend_id", resendId).eq("event_type", "sent").maybeSingle());
      if (sentRow) {
        resolvedType = sentRow.email_type;
        resolvedSub = sentRow.subscriber_id;
        campaignKey = campaignKey || sentRow.campaign_key;
      }
    }
    await data.result(data.table("email_events").insert({
      resend_id: resendId,
      email_type: resolvedType,
      subscriber_id: resolvedSub,
      campaign_key: campaignKey,
      event_type: eventType,
      metadata
    }));
    return;
  }
  if (resendId && eventType === "sent") {
    await store.redis("SET", `${REDIS_RESEND_MAP}${resendId}`, emailType, "EX", 30 * 86400);
  }
  await store.redis("HINCRBY", REDIS_STATS, eventType, 1);
  if (eventType === "sent") {
    await store.redis("HINCRBY", REDIS_STATS, `sent:${emailType}`, 1);
    if (campaignKey && subscriberId) {
      await store.redis("SADD", `email:sent:${campaignKey}`, subscriberId);
      await store.redis("EXPIRE", `email:sent:${campaignKey}`, 30 * 86400);
    }
  }
}

async function listSentSubscriberIdsForCampaign(campaignKey) {
  if (!campaignKey) return new Set();
  if (data.enabled) {
    const rows = await paginateSupabase(() => data.table("email_events").select("subscriber_id")
      .eq("campaign_key", campaignKey).eq("event_type", "sent").not("subscriber_id", "is", null));
    return new Set(rows.map((r) => r.subscriber_id));
  }
  const members = await store.redis("SMEMBERS", `email:sent:${campaignKey}`);
  return new Set(Array.isArray(members) ? members : []);
}

async function getEmailStats() {
  if (data.enabled) {
    const [subs, events] = await Promise.all([
      data.result(data.table("subscribers").select("confirmed,subscribed_weekly,subscribed_streak")),
      data.result(data.table("email_events").select("event_type,email_type"))
    ]);
    let confirmed = 0, weekly = 0, streak = 0, pending = 0;
    for (const s of subs || []) {
      if (s.confirmed) {
        confirmed++;
        if (s.subscribed_weekly) weekly++;
        if (s.subscribed_streak) streak++;
      } else {
        pending++;
      }
    }
    const counts = { sent: 0, sentWeekly: 0, sentStreak: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, returnVisits: 0 };
    for (const e of events || []) {
      if (e.event_type === "sent") {
        counts.sent++;
        if (e.email_type === "weekly") counts.sentWeekly++;
        if (e.email_type === "streak") counts.sentStreak++;
      } else if (e.event_type === "delivered") counts.delivered++;
      else if (e.event_type === "opened") counts.opened++;
      else if (e.event_type === "clicked") counts.clicked++;
      else if (e.event_type === "bounced") counts.bounced++;
      else if (e.event_type === "visit") counts.returnVisits++;
    }
    return {
      subscribers: { total: confirmed, weekly, streak, pending },
      emailsSent: { total: counts.sent, weekly: counts.sentWeekly, streak: counts.sentStreak },
      delivered: counts.delivered,
      opened: counts.opened,
      clicked: counts.clicked,
      bounced: counts.bounced,
      returnVisits: counts.returnVisits
    };
  }

  const [subs, statsRaw] = await Promise.all([
    listAllRedisSubscribers(),
    store.redis("HGETALL", REDIS_STATS)
  ]);
  let confirmed = 0, weekly = 0, streak = 0, pending = 0;
  for (const s of subs) {
    if (s.confirmed) {
      confirmed++;
      if (s.subscribedWeekly) weekly++;
      if (s.subscribedStreak) streak++;
    } else {
      pending++;
    }
  }
  const map = {};
  for (let i = 0; i < (statsRaw || []).length; i += 2) map[statsRaw[i]] = Number(statsRaw[i + 1] || 0);
  return {
    subscribers: { total: confirmed, weekly, streak, pending },
    emailsSent: { total: map.sent || 0, weekly: map["sent:weekly"] || 0, streak: map["sent:streak"] || 0 },
    delivered: map.delivered || 0,
    opened: map.opened || 0,
    clicked: map.clicked || 0,
    bounced: map.bounced || 0,
    returnVisits: map.visit || 0
  };
}

module.exports = {
  normalizeEmail,
  validTimezone,
  makeToken,
  saveUserTimezone,
  getUserTimezone,
  getSubscriberByEmail,
  getSubscriberByUserId,
  getSubscriberByToken,
  getSubscriberByConfirmToken,
  upsertSubscriber,
  confirmSubscriberByToken,
  updateSubscriberByToken,
  listConfirmedWeeklySubscribers,
  listConfirmedStreakSubscribers,
  markStreakEmailSent,
  getWeeklyConfig,
  saveWeeklyConfig,
  recordEmailEvent,
  listSentSubscriberIdsForCampaign,
  getEmailStats,
  getSubscriberById
};
