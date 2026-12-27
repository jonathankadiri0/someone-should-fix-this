"use strict";

const crypto = require("node:crypto");
const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp } = require("./http");
const store = require("./store");
const data = require("./supabase-data");
const auth = require("./auth");
const reactions = require("./reactions");
const { findById, ID_PATTERN } = require("./problems");
const resend = require("./resend");
const emailStore = require("./email-store");
const templates = require("./email-templates");
const follows = require("./follows");
const funnel = require("./funnel");
const { siteOrigin: requestOrigin } = require("./site-origin");
const { summarizeProgress } = require("../../activity-progress");

const CONFIRM_TTL_MS = 48 * 60 * 60 * 1000;
const RATE_WINDOW_SECONDS = 60 * 60;

function timingSafeMatch(given, expected) {
  if (!expected || typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function sendHtml(res, status, { html, csp }) {
  res.statusCode = status;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (csp) res.setHeader("Content-Security-Policy", csp);
  res.end(html);
}

async function readRawBody(req, maxBytes = 65536) {
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("body_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function currentWeekKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Dublin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const year = Number(get("year"));
  const month = Number(get("month"));
  const dayNum = Number(get("day"));
  const date = new Date(Date.UTC(year, month - 1, dayNum));
  const dow = date.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  // On Monday, target today's digest; on Tue–Sun, target the upcoming Monday so advance admin picks carry into Monday's send.
  const daysUntilMonday = dow === 1 ? 0 : (8 - dow) % 7;
  date.setUTCDate(date.getUTCDate() + daysUntilMonday);
  return date.toISOString().slice(0, 10);
}

function formatWeekLabel(weekKey) {
  const date = new Date(`${weekKey}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return weekKey;
  return new Intl.DateTimeFormat("en-IE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
}

function localTimeParts(now, timeZone) {
  let tz = emailStore.validTimezone(timeZone) ? timeZone : "UTC";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value || "0");
  const year = get("year");
  const month = get("month");
  const dayNum = get("day");
  const hour = get("hour");
  const dateStr = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
  const localDay = Math.floor(Date.UTC(year, month - 1, dayNum) / 86400000);
  return { hour, dateStr, localDay };
}

function verifyCronAuth(req) {
  const secret = process.env.CRON_SECRET;
  const header = String(req.headers.authorization || "");
  if (!secret || !header.startsWith("Bearer ")) return false;
  return timingSafeMatch(header.slice(7), secret);
}

function verifyStatsKey(req) {
  if (!process.env.STATS_KEY) return { ok: false, status: 503, error: "stats_not_configured" };
  const key = new URL(req.url, "http://x").searchParams.get("key");
  if (!timingSafeMatch(key, process.env.STATS_KEY)) return { ok: false, status: 401, error: "bad_key" };
  return { ok: true };
}

function verifySvixSignature(rawBody, headers, secret) {
  const id = headers["svix-id"];
  const timestamp = headers["svix-timestamp"];
  const sigHeader = headers["svix-signature"];
  if (!id || !timestamp || !sigHeader) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const keyStr = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = Buffer.from(keyStr, "base64");
  const expected = crypto.createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
  const signatures = String(sigHeader).split(" ").map((part) => part.split(",")[1]).filter(Boolean);
  return signatures.some((sig) => {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

async function buildWeeklyDigestPayload(req, overrideFeaturedId = null) {
  const weekKey = currentWeekKey();
  const config = await emailStore.getWeeklyConfig(weekKey);
  const candidates = await reactions.board("week", 20);
  const fallbackAll = candidates.length < 5 ? await reactions.board("all", 10) : [];
  const merged = [...candidates];
  for (const item of fallbackAll) {
    if (!merged.some((m) => m.problem.id === item.problem.id)) merged.push(item);
  }
  const topProblems = merged.slice(0, 5);
  const requestedFeaturedId = overrideFeaturedId || config?.featuredProblemId || null;

  let featured = null;
  if (requestedFeaturedId && ID_PATTERN.test(requestedFeaturedId)) {
    featured = merged.find((item) => item.problem.id === requestedFeaturedId) || null;
    if (!featured) {
      const problem = await findById(requestedFeaturedId);
      if (problem) {
        const counts = (await reactions.read([problem.id]))[problem.id];
        featured = { problem, counts, score: counts?.score || 0 };
      }
    }
  }
  if (!featured) featured = topProblems[0] || null;

  const origin = requestOrigin(req);
  const campaignKey = `weekly-${weekKey}`;
  return { weekKey, weekLabel: formatWeekLabel(weekKey), campaignKey, origin, featured, topProblems, candidates: merged, config };
}

async function handleSubscribers(req, res) {
  if (!allowMethods(req, res, ["GET", "POST", "PATCH"])) return;
  if (req.method !== "GET" && !checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");

  if (req.method === "GET") {
    const user = await auth.currentUser(req);
    if (!user) return fail(res, 401, "not_signed_in");
    const [sub, tz] = await Promise.all([
      emailStore.getSubscriberByUserId(user.id),
      emailStore.getUserTimezone(user.id)
    ]);
    return send(res, 200, {
      subscribedWeekly: Boolean(sub?.confirmed && sub?.subscribedWeekly),
      subscribedStreak: Boolean(sub?.confirmed && sub?.subscribedStreak),
      email: sub?.email || null,
      hasEmail: Boolean(sub?.email && sub?.confirmed),
      fixAlerts: Boolean(sub?.confirmed) && await follows.alertsOn(sub.id),
      timezone: sub?.timezone || tz || null
    });
  }

  const body = await readJsonOrFail(req, res);
  if (!body) return;

  if (req.method === "PATCH") {
    const user = await auth.currentUser(req);
    if (!user) return fail(res, 401, "not_signed_in");
    const timezone = emailStore.validTimezone(body.timezone) ? body.timezone : null;
    if (timezone) await emailStore.saveUserTimezone(user.id, timezone);

    const wantsWeekly = body.subscribedWeekly;
    const wantsStreak = body.subscribedStreak;
    if (wantsWeekly === undefined && wantsStreak === undefined && body.email === undefined) {
      return send(res, 200, { ok: true, timezone });
    }

    const existing = await emailStore.getSubscriberByUserId(user.id);
    const parsedEmail = body.email !== undefined ? emailStore.normalizeEmail(body.email) : null;
    if (body.email !== undefined && !parsedEmail) return fail(res, 400, "invalid_email");
    const targetEmail = parsedEmail || existing?.email || null;

    if ((wantsWeekly === true || wantsStreak === true) && !targetEmail) {
      return fail(res, 400, "email_required");
    }
    if (!targetEmail) {
      return send(res, 200, {
        subscribedWeekly: false,
        subscribedStreak: false,
        email: null,
        hasEmail: false,
        timezone
      });
    }

    const emailChanged = !existing || existing.email !== targetEmail || !existing.confirmed;
    if (emailChanged) {
      const byEmail = await emailStore.getSubscriberByEmail(targetEmail);
      if (byEmail && byEmail.id !== existing?.id) {
        return fail(res, 409, "email_in_use");
      }
      const emailHash = crypto.createHash("sha256").update(targetEmail).digest("hex");
      if (!(await store.underLimit(`email:sub:ip:${clientIp(req)}`, 20, RATE_WINDOW_SECONDS))) {
        return fail(res, 429, "rate_limited");
      }
      if (!(await store.underLimit(`email:acct:addr:${emailHash}`, 5, RATE_WINDOW_SECONDS))) {
        return fail(res, 429, "rate_limited");
      }
      const confirmToken = `acct_${emailStore.makeToken()}`;
      const confirmExpiresAt = new Date(Date.now() + CONFIRM_TTL_MS).toISOString();
      const pending = await emailStore.upsertSubscriber({
        email: targetEmail,
        userId: user.id,
        subscribedWeekly: wantsWeekly !== undefined ? Boolean(wantsWeekly) : Boolean(existing?.subscribedWeekly),
        subscribedStreak: wantsStreak !== undefined ? Boolean(wantsStreak) : Boolean(existing?.subscribedStreak),
        confirmed: false,
        confirmToken,
        confirmExpiresAt,
        timezone,
        consentGivenAt: (wantsWeekly === true || wantsStreak === true) ? new Date().toISOString() : undefined
      });
      if (resend.configured()) {
        const origin = requestOrigin(req);
        const confirmUrl = `${origin}/api/email/confirm?token=${encodeURIComponent(confirmToken)}`;
        const unsubscribeUrl = `${origin}/api/email/unsubscribe?token=${encodeURIComponent(pending.unsubscribeToken)}`;
        const rendered = templates.renderConfirmEmail({ origin, confirmUrl, unsubscribeUrl });
        try {
          const sent = await resend.sendEmail({
            to: [targetEmail],
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
            headers: {
              "List-Unsubscribe": `<${unsubscribeUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
            }
          });
          await emailStore.recordEmailEvent({
            resendId: sent?.id || null,
            emailType: "confirm",
            subscriberId: pending.id,
            eventType: "sent"
          });
        } catch {
          console.error("Subscriber email confirmation: delivery failed");
        }
      }
      return send(res, 202, {
        pendingConfirmation: true,
        message: "Check your inbox to confirm your email address.",
        subscribedWeekly: false,
        subscribedStreak: false,
        email: pending.email,
        hasEmail: false,
        timezone: pending.timezone
      });
    }

    const updated = await emailStore.upsertSubscriber({
      email: targetEmail,
      userId: user.id,
      subscribedWeekly: wantsWeekly !== undefined ? Boolean(wantsWeekly) : undefined,
      subscribedStreak: wantsStreak !== undefined ? Boolean(wantsStreak) : undefined,
      confirmed: true,
      timezone,
      consentGivenAt: (wantsWeekly === true || wantsStreak === true) ? new Date().toISOString() : undefined
    });

    return send(res, 200, {
      subscribedWeekly: updated.subscribedWeekly,
      subscribedStreak: updated.subscribedStreak,
      email: updated.email,
      hasEmail: true,
      timezone: updated.timezone
    });
  }

  // POST: visitor double opt-in from the 15-swipe newsletter card
  const email = emailStore.normalizeEmail(body.email);
  if (!email) return fail(res, 400, "invalid_email");
  const timezone = emailStore.validTimezone(body.timezone) ? body.timezone : null;

  const emailHash = crypto.createHash("sha256").update(email).digest("hex");
  if (!(await store.underLimit(`email:sub:ip:${clientIp(req)}`, 20, RATE_WINDOW_SECONDS))) {
    return fail(res, 429, "rate_limited");
  }
  if (!(await store.underLimit(`email:sub:addr:${emailHash}`, 5, RATE_WINDOW_SECONDS))) {
    return fail(res, 429, "rate_limited");
  }

  const existing = await emailStore.getSubscriberByEmail(email);
  if (existing?.confirmed && existing?.subscribedWeekly) {
    return send(res, 202, { message: "Check your inbox to confirm your subscription." });
  }

  const hasActiveConfirm = Boolean(existing?.confirmToken && existing.confirmExpiresAt && Date.parse(existing.confirmExpiresAt) > Date.now());
  const confirmToken = hasActiveConfirm ? existing.confirmToken : `wk_${emailStore.makeToken()}`;
  const confirmExpiresAt = hasActiveConfirm ? existing.confirmExpiresAt : new Date(Date.now() + CONFIRM_TTL_MS).toISOString();
  const subscriber = await emailStore.upsertSubscriber({
    email,
    subscribedWeekly: existing?.subscribedWeekly ?? false,
    confirmed: existing?.confirmed ?? false,
    confirmToken,
    confirmExpiresAt,
    timezone: existing?.confirmed ? existing.timezone : timezone
  });

  if (resend.configured()) {
    const origin = requestOrigin(req);
    const confirmUrl = `${origin}/api/email/confirm?token=${encodeURIComponent(confirmToken)}`;
    const unsubscribeUrl = `${origin}/api/email/unsubscribe?token=${encodeURIComponent(subscriber.unsubscribeToken)}`;
    const rendered = templates.renderConfirmEmail({ origin, confirmUrl, unsubscribeUrl });
    try {
      const sent = await resend.sendEmail({
        to: [email],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        }
      });
      await emailStore.recordEmailEvent({
        resendId: sent?.id || null,
        emailType: "confirm",
        subscriberId: subscriber.id,
        eventType: "sent"
      });
    } catch {
      console.error("Newsletter confirm email: delivery failed");
    }
  }

  return send(res, 202, { message: "Check your inbox to confirm your subscription." });
}

async function handleConfirm(req, res) {
  if (!allowMethods(req, res, ["GET"])) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const token = new URL(req.url, "http://x").searchParams.get("token") || "";
  const result = await emailStore.confirmSubscriberByToken(token);
  if (result.ok && token.startsWith("fix_") && result.subscriber.userId) await funnel.track(["followed"], result.subscriber.userId);
  const origin = requestOrigin(req);
  const unsubscribeUrl = result.subscriber
    ? `${origin}/api/email/unsubscribe?token=${encodeURIComponent(result.subscriber.unsubscribeToken)}`
    : null;
  sendHtml(res, result.ok ? 200 : 400, templates.renderConfirmPage({
    ok: result.ok,
    alreadyConfirmed: result.alreadyConfirmed,
    unsubscribeUrl,
    fixAlerts: token.startsWith("fix_")
  }));
}

async function handleUnsubscribe(req, res) {
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const params = new URL(req.url, "http://x").searchParams;
  const token = params.get("token") || "";
  const subscriber = await emailStore.getSubscriberByToken(token);

  if (req.method === "GET") {
    return sendHtml(res, subscriber ? 200 : 404, templates.renderUnsubscribePage({
      subscriber, token, fixAlerts: subscriber ? await follows.alertsOn(subscriber.id) : false
    }));
  }

  if (!subscriber) {
    return sendHtml(res, 404, templates.renderUnsubscribePage({ subscriber: null, token }));
  }

  const raw = await readRawBody(req, 4096);
  const form = new URLSearchParams(raw);

  // RFC 8058 One-Click Unsubscribe from mail clients (supports both form-urlencoded and multipart/form-data)
  const isOneClick = form.get("List-Unsubscribe") === "One-Click"
    || /name=["']?List-Unsubscribe["']?[\r\n\s]+One-Click/i.test(raw)
    || raw.includes("List-Unsubscribe=One-Click");
  if (isOneClick) {
    const type = params.get("type");
    if (type === "fix" || (type !== "weekly" && type !== "streak")) await follows.setAlerts(subscriber.id, false);
    if (type === "fix") return send(res, 200, { ok: true });
    const patch = type === "weekly"
      ? { subscribedWeekly: false }
      : type === "streak"
        ? { subscribedStreak: false }
        : { subscribedWeekly: false, subscribedStreak: false };
    await emailStore.updateSubscriberByToken(token, patch);
    return send(res, 200, { ok: true });
  }

  const action = form.get("action");
  if (action !== "save" && action !== "unsubscribe_all") {
    return fail(res, 400, "invalid_action");
  }
  const unsubscribedAll = action === "unsubscribe_all";
  const updated = await emailStore.updateSubscriberByToken(token, unsubscribedAll
    ? { subscribedWeekly: false, subscribedStreak: false }
    : { subscribedWeekly: form.get("weekly") === "1", subscribedStreak: form.get("streak") === "1" });
  const fixAlerts = !unsubscribedAll && form.get("fix") === "1";
  await follows.setAlerts(subscriber.id, fixAlerts);

  sendHtml(res, 200, templates.renderUnsubscribePage({
    subscriber: updated,
    token,
    fixAlerts,
    saved: !unsubscribedAll,
    unsubscribedAll
  }));
}

async function handleWeeklyPreview(req, res) {
  if (!allowMethods(req, res, ["GET"])) return;
  const authCheck = verifyStatsKey(req);
  if (!authCheck.ok) return fail(res, authCheck.status, authCheck.error);
  if (!store.configured()) return fail(res, 503, "storage_unavailable");

  const params = new URL(req.url, "http://x").searchParams;
  const featuredParam = params.get("featured");
  const payload = await buildWeeklyDigestPayload(req, featuredParam);
  const subscribers = await emailStore.listConfirmedWeeklySubscribers();
  const sampleUnsub = `${payload.origin}/api/email/unsubscribe?token=preview-token`;
  const rendered = templates.renderWeeklyDigestEmail({
    origin: payload.origin,
    weekLabel: payload.weekLabel,
    campaignKey: payload.campaignKey,
    featured: payload.featured,
    topProblems: payload.topProblems,
    unsubscribeUrl: sampleUnsub
  });

  send(res, 200, {
    weekKey: payload.weekKey,
    weekLabel: payload.weekLabel,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    featured: payload.featured,
    topProblems: payload.topProblems,
    candidates: payload.candidates.map((c) => ({ id: c.problem.id, text: c.problem.text, score: c.score })),
    confirmedWeeklyCount: subscribers.length,
    lastSentAt: payload.config?.sentAt || null,
    lastSentCount: payload.config?.sentCount || 0
  });
}

async function dispatchWeeklyDigest(req, { featuredProblemId = null, force = false } = {}) {
  const payload = await buildWeeklyDigestPayload(req, featuredProblemId);
  if (!force && payload.config?.sentAt) {
    return { skipped: true, reason: "already_sent", weekKey: payload.weekKey, sentCount: payload.config.sentCount };
  }
  const subscribers = await emailStore.listConfirmedWeeklySubscribers();
  const alreadySentIds = await emailStore.listSentSubscriberIdsForCampaign(payload.campaignKey);
  let sent = 0;
  let skippedExisting = 0;
  let failed = 0;
  for (const sub of subscribers) {
    if (alreadySentIds.has(sub.id)) {
      skippedExisting++;
      continue;
    }
    const unsubscribeUrl = `${payload.origin}/api/email/unsubscribe?token=${encodeURIComponent(sub.unsubscribeToken)}&type=weekly`;
    const rendered = templates.renderWeeklyDigestEmail({
      origin: payload.origin,
      weekLabel: payload.weekLabel,
      campaignKey: payload.campaignKey,
      featured: payload.featured,
      topProblems: payload.topProblems,
      unsubscribeUrl
    });
    try {
      const result = await resend.sendEmail({
        to: [sub.email],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        },
        tags: [{ name: "type", value: "weekly" }, { name: "week", value: payload.weekKey }]
      });
      await emailStore.recordEmailEvent({
        resendId: result?.id || null,
        emailType: "weekly",
        subscriberId: sub.id,
        campaignKey: payload.campaignKey,
        eventType: "sent"
      });
      sent++;
    } catch {
      failed++;
    }
  }
  const totalDelivered = skippedExisting + sent;
  await emailStore.saveWeeklyConfig(payload.weekKey, {
    featuredProblemId: payload.featured?.problem?.id || null,
    sentAt: failed === 0 ? new Date().toISOString() : null,
    sentCount: totalDelivered
  });
  return { skipped: false, weekKey: payload.weekKey, sent, skippedExisting, failed, totalSubscribers: subscribers.length };
}

async function handleWeeklySend(req, res) {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  const authCheck = verifyStatsKey(req);
  if (!authCheck.ok) return fail(res, authCheck.status, authCheck.error);
  if (!store.configured()) return fail(res, 503, "storage_unavailable");

  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const featuredProblemId = typeof body.featuredProblemId === "string" && ID_PATTERN.test(body.featuredProblemId)
    ? body.featuredProblemId : null;

  if (body.mode === "save") {
    const weekKey = currentWeekKey();
    const cfg = await emailStore.saveWeeklyConfig(weekKey, { featuredProblemId });
    return send(res, 200, { ok: true, config: cfg });
  }

  if (!resend.configured()) return fail(res, 503, "email_not_configured");

  if (body.mode === "test") {
    const testEmail = emailStore.normalizeEmail(body.testEmail);
    if (!testEmail) return fail(res, 400, "invalid_email");
    const payload = await buildWeeklyDigestPayload(req, featuredProblemId);
    const unsubscribeUrl = `${payload.origin}/api/email/unsubscribe?token=test-preview`;
    const rendered = templates.renderWeeklyDigestEmail({
      origin: payload.origin,
      weekLabel: payload.weekLabel,
      campaignKey: payload.campaignKey,
      featured: payload.featured,
      topProblems: payload.topProblems,
      unsubscribeUrl
    });
    const result = await resend.sendEmail({
      to: [testEmail],
      subject: `[Test] ${rendered.subject}`,
      html: rendered.html,
      text: rendered.text,
      headers: {
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
      }
    });
    return send(res, 200, { ok: true, id: result?.id || null, to: testEmail });
  }

  if (body.mode === "live") {
    if (featuredProblemId) {
      await emailStore.saveWeeklyConfig(currentWeekKey(), { featuredProblemId });
    }
    const result = await dispatchWeeklyDigest(req, { featuredProblemId, force: true });
    return send(res, 200, { ok: true, ...result });
  }

  return fail(res, 400, "invalid_mode");
}

async function handleCronWeekly(req, res) {
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  if (!verifyCronAuth(req)) return fail(res, 401, "unauthorized");
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  if (!resend.configured()) return fail(res, 503, "email_not_configured");
  const result = await dispatchWeeklyDigest(req, { force: false });
  return send(res, 200, { ok: true, ...result });
}

async function readUserActivitySources(userId) {
  if (data.enabled) {
    const rows = await data.result(data.table("account_activity").select("snapshot").eq("user_id", userId));
    return (rows || []).map((r) => r.snapshot);
  }
  const values = await store.redis("HVALS", `engagement:account-activity:${userId}`);
  return (values || []).map((v) => JSON.parse(v));
}

async function handleCronStreak(req, res) {
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  if (!verifyCronAuth(req)) return fail(res, 401, "unauthorized");
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  if (!resend.configured()) return fail(res, 503, "email_not_configured");

  const params = new URL(req.url, "http://x").searchParams;
  const nowParam = params.get("now");
  const now = nowParam && !Number.isNaN(Date.parse(nowParam)) ? new Date(nowParam) : new Date();
  const origin = requestOrigin(req);
  const subscribers = await emailStore.listConfirmedStreakSubscribers();

  let checked = 0;
  let sent = 0;
  let skipped = 0;

  for (const sub of subscribers) {
    checked++;
    const tz = sub.timezone || (await emailStore.getUserTimezone(sub.userId)) || "UTC";
    const { hour, dateStr, localDay } = localTimeParts(now, tz);
    if (hour !== 19 || sub.lastStreakEmailDate === dateStr) {
      skipped++;
      continue;
    }
    const sources = await readUserActivitySources(sub.userId);
    const progress = summarizeProgress(sources, localDay);
    if (progress.streak < 3 || progress.seenToday > 0) {
      skipped++;
      continue;
    }
    const campaignKey = `streak-${dateStr}`;
    const unsubscribeUrl = `${origin}/api/email/unsubscribe?token=${encodeURIComponent(sub.unsubscribeToken)}&type=streak`;
    const rendered = templates.renderStreakReminderEmail({
      origin,
      streak: progress.streak,
      campaignKey,
      unsubscribeUrl
    });
    try {
      const result = await resend.sendEmail({
        to: [sub.email],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        },
        tags: [{ name: "type", value: "streak" }, { name: "date", value: dateStr }]
      });
      await emailStore.markStreakEmailSent(sub, dateStr);
      await emailStore.recordEmailEvent({
        resendId: result?.id || null,
        emailType: "streak",
        subscriberId: sub.id,
        campaignKey,
        eventType: "sent",
        metadata: { streak: progress.streak }
      });
      sent++;
    } catch {
      skipped++;
    }
  }

  return send(res, 200, { ok: true, checked, sent, skipped });
}

async function handleWebhookResend(req, res) {
  if (!allowMethods(req, res, ["POST"])) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");

  let raw;
  try {
    raw = await readRawBody(req, 65536);
  } catch {
    return fail(res, 400, "invalid_body");
  }

  if (!process.env.RESEND_WEBHOOK_SECRET) {
    return fail(res, 503, "webhook_not_configured");
  }
  if (!verifySvixSignature(raw, req.headers, process.env.RESEND_WEBHOOK_SECRET)) {
    return fail(res, 401, "invalid_signature");
  }

  let payload;
  try {
    payload = JSON.parse(raw || "{}");
  } catch {
    return fail(res, 400, "invalid_json");
  }

  const map = {
    "email.delivered": "delivered",
    "email.opened": "opened",
    "email.clicked": "clicked",
    "email.bounced": "bounced",
    "email.complained": "complained"
  };
  const eventType = map[payload?.type];
  if (!eventType) return send(res, 200, { ignored: true });

  const resendId = payload?.data?.email_id || null;
  await emailStore.recordEmailEvent({
    resendId,
    emailType: "weekly",
    eventType,
    metadata: payload?.data?.click ? { link: payload.data.click.link } : null
  });
  return send(res, 200, { ok: true, eventType });
}

async function handleVisit(req, res) {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  if (!(await store.underLimit(`email:visit:${clientIp(req)}`, 60, RATE_WINDOW_SECONDS))) {
    return fail(res, 429, "rate_limited");
  }
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const medium = body.medium === "streak" ? "streak" : "weekly";
  const campaign = typeof body.campaign === "string" ? body.campaign.slice(0, 80) : null;
  await emailStore.recordEmailEvent({
    emailType: medium,
    campaignKey: campaign,
    eventType: "visit"
  });
  return send(res, 204);
}

async function handle(req, res, action) {
  switch (action) {
    case "subscribers": return handleSubscribers(req, res);
    case "confirm": return handleConfirm(req, res);
    case "unsubscribe": return handleUnsubscribe(req, res);
    case "weekly-preview": return handleWeeklyPreview(req, res);
    case "weekly-send": return handleWeeklySend(req, res);
    case "cron-weekly": return handleCronWeekly(req, res);
    case "cron-streak": return handleCronStreak(req, res);
    case "webhook-resend": return handleWebhookResend(req, res);
    case "visit": return handleVisit(req, res);
    default: return fail(res, 404, "not_found");
  }
}

module.exports = {
  handle,
  currentWeekKey,
  localTimeParts,
  verifySvixSignature
};
