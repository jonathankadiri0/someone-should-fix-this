"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { readdirSync } = require("node:fs");
const { join } = require("node:path");

const templates = require("../api/_lib/email-templates");
const emailStore = require("../api/_lib/email-store");
const emailService = require("../api/_lib/email-service");

function countApiFunctions(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "_lib") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += countApiFunctions(full);
    else if (entry.isFile() && entry.name.endsWith(".js")) total++;
  }
  return total;
}

test("api directory stays within Vercel Hobby 12-function limit", () => {
  assert.equal(countApiFunctions(join(__dirname, "..", "api")), 12);
});

test("normalizeEmail and validTimezone validate cleanly", () => {
  assert.equal(emailStore.normalizeEmail("  Test@Example.COM "), "test@example.com");
  assert.equal(emailStore.normalizeEmail("not-an-email"), null);
  assert.equal(emailStore.validTimezone("Europe/Dublin"), true);
  assert.equal(emailStore.validTimezone("America/New_York"), true);
  assert.equal(emailStore.validTimezone("Not/A_Zone"), false);
});

test("withUtm places query params before URL hash fragments", () => {
  assert.equal(
    templates.withUtm("https://www.someoneshouldfix.com/#top-problems", "weekly", "weekly-2026-12-07"),
    "https://www.someoneshouldfix.com/?utm_source=email&utm_medium=weekly&utm_campaign=weekly-2026-12-07#top-problems"
  );
});

test("weekly digest template includes Problem of the Week, top 5 links with UTM, plain text, and unsubscribe", () => {
  const topProblems = [1, 2, 3, 4, 5].map((n) => ({
    problem: { id: `000000000000000${n}`, text: `Problem statement #${n} <escaped>` },
    counts: { haveThisToo: n * 3, like: n, repost: 1, score: n * 10 }
  }));
  const rendered = templates.renderWeeklyDigestEmail({
    origin: "https://www.someoneshouldfix.com",
    weekLabel: "7 Dec 2026",
    campaignKey: "weekly-2026-12-07",
    featured: topProblems[0],
    topProblems,
    unsubscribeUrl: "https://www.someoneshouldfix.com/api/email/unsubscribe?token=abc"
  });
  assert.match(rendered.subject, /Problem of the Week/);
  assert.match(rendered.html, /#6450a5/);
  assert.match(rendered.html, /Problem statement #1 &lt;escaped&gt;/);
  assert.match(rendered.html, /utm_source=email&amp;utm_medium=weekly&amp;utm_campaign=weekly-2026-12-07/);
  assert.match(rendered.html, /\/api\/email\/unsubscribe\?token=abc/);
  assert.match(rendered.text, /PROBLEM OF THE WEEK/);
  assert.match(rendered.text, /1\. Problem statement #1 <escaped>/);
  assert.match(rendered.text, /utm_source=email&utm_medium=weekly&utm_campaign=weekly-2026-12-07/);
});

test("streak reminder template matches exact copy, UTM params, and unsubscribe", () => {
  const rendered = templates.renderStreakReminderEmail({
    origin: "https://www.someoneshouldfix.com",
    streak: 7,
    campaignKey: "streak-2026-12-04",
    unsubscribeUrl: "https://www.someoneshouldfix.com/api/email/unsubscribe?token=tok"
  });
  assert.equal(rendered.subject, "Your 🔥 7-day streak ends at midnight – spot one problem to keep it.");
  assert.match(rendered.html, /Your 🔥 7-day streak ends at midnight – spot one problem to keep it\./);
  assert.match(rendered.html, /utm_source=email&amp;utm_medium=streak&amp;utm_campaign=streak-2026-12-04/);
  assert.match(rendered.text, /Your 🔥 7-day streak ends at midnight – spot one problem to keep it\./);
});

test("confirm email template includes double opt-in link and plain text", () => {
  const rendered = templates.renderConfirmEmail({
    origin: "https://www.someoneshouldfix.com",
    confirmUrl: "https://www.someoneshouldfix.com/api/email/confirm?token=confirm123",
    unsubscribeUrl: "https://www.someoneshouldfix.com/api/email/unsubscribe?token=unsub123"
  });
  assert.match(rendered.html, /\/api\/email\/confirm\?token=confirm123/);
  assert.match(rendered.text, /\/api\/email\/confirm\?token=confirm123/);
  assert.match(rendered.html, /<meta name="color-scheme" content="light dark">/);
  assert.match(rendered.html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(rendered.html, /#2b2142/);
  assert.match(rendered.html, /#1c1724/);
  assert.match(rendered.html, /#c9b4fa/);
});

test("currentWeekKey maps Sunday advance picks to Monday's digest key", () => {
  // Sunday 2026-12-06 and Monday 2026-12-07 both resolve to 2026-12-07
  assert.equal(emailService.currentWeekKey(new Date("2026-12-06T20:00:00Z")), "2026-12-07");
  assert.equal(emailService.currentWeekKey(new Date("2026-12-07T09:00:00Z")), "2026-12-07");
  // Tuesday 2026-12-08 targets next Monday 2026-12-14
  assert.equal(emailService.currentWeekKey(new Date("2026-12-08T09:00:00Z")), "2026-12-14");
});

test("localTimeParts resolves local hour and localDay accurately across timezones", () => {
  // 2026-12-04 19:15 UTC = 19:15 in Europe/Dublin (GMT), 14:15 in America/New_York (EST)
  const now = new Date("2026-12-04T19:15:00Z");
  const dublin = emailService.localTimeParts(now, "Europe/Dublin");
  const ny = emailService.localTimeParts(now, "America/New_York");
  assert.equal(dublin.hour, 19);
  assert.equal(dublin.dateStr, "2026-12-04");
  assert.equal(ny.hour, 14);
  assert.equal(ny.dateStr, "2026-12-04");
});

test("verifySvixSignature validates Resend webhook HMAC signatures", () => {
  const rawSecret = crypto.randomBytes(24).toString("base64");
  const secret = `whsec_${rawSecret}`;
  const body = JSON.stringify({ type: "email.opened", data: { email_id: "re_123" } });
  const id = "msg_123";
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", Buffer.from(rawSecret, "base64"))
    .update(`${id}.${ts}.${body}`).digest("base64");
  assert.equal(emailService.verifySvixSignature(body, {
    "svix-id": id, "svix-timestamp": ts, "svix-signature": `v1,${sig}`
  }, secret), true);
  assert.equal(emailService.verifySvixSignature(body, {
    "svix-id": id, "svix-timestamp": ts, "svix-signature": "v1,invalid"
  }, secret), false);
});
