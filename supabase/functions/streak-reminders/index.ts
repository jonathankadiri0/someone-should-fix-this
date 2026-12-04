// Supabase Edge Function: hourly streak reminder dispatcher.
// Runs via pg_cron every hour; sends at 19:00 in each subscriber's local timezone
// when they have a 3+ day streak and have not swiped yet today.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SITE_ORIGIN = Deno.env.get("SITE_ORIGIN") || "https://www.someoneshouldfix.com";
const EMAIL_FROM = Deno.env.get("EMAIL_FROM") || "Someone Should Fix This <hello@someoneshouldfix.com>";

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function localTimeParts(now: Date, timeZone: string): { hour: number; dateStr: string; localDay: number } {
  let tz = timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(now);
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || "0");
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = get("hour");
  const dateStr = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const localDay = Math.floor(Date.UTC(year, month - 1, day) / 86400000);
  return { hour, dateStr, localDay };
}

interface ActivitySnapshot {
  total: number;
  days: Record<string, number>;
  reactions?: string[];
  legacy?: { last: number; otherLast?: number; importedOn: number; streak: number; best: number };
}

function summarizeProgress(sources: ActivitySnapshot[], today: number) {
  const days = new Map<number, number>();
  const ranges: [number, number][] = [];
  const history: NonNullable<ActivitySnapshot["legacy"]>[] = [];
  let best = 0;
  for (const source of sources) {
    for (const [d, count] of Object.entries(source.days || {})) {
      const date = Number(d);
      days.set(date, (days.get(date) || 0) + count);
    }
    if (source.legacy) history.push(source.legacy);
  }
  const swipeDays = [...days.keys()].sort((a, b) => a - b);
  for (const { last, otherLast = last, importedOn, streak, best: previousBest } of history) {
    best = Math.max(best, previousBest);
    const earliest = Math.min(last, otherLast);
    const latest = Math.max(last, otherLast);
    const firstSwipe = swipeDays.find((d) => d >= importedOn && d <= today);
    const end = Math.max(earliest, Math.min(latest, firstSwipe === undefined ? today : firstSwipe - 1));
    if (streak) ranges.push([end - streak + 1, end]);
  }
  for (const d of swipeDays) ranges.push([d, d]);
  let streak = 0;
  let start = 0;
  let end = -Infinity;
  for (const [first, last] of ranges.sort((a, b) => a[0] - b[0])) {
    if (first > today) break;
    if (first > end + 1) start = first;
    end = Math.max(end, Math.min(last, today));
    const run = end - start + 1;
    best = Math.max(best, run);
    if (end >= today - 1) streak = run;
  }
  return { streak, best, seenToday: days.get(today) || 0 };
}

function renderStreakEmail(streak: number, unsubscribeToken: string, dateStr: string) {
  const subject = `Your 🔥 ${streak}-day streak ends at midnight – spot one problem to keep it.`;
  const ctaUrl = `${SITE_ORIGIN}/?utm_source=email&utm_medium=streak&utm_campaign=streak-${dateStr}`;
  const unsubUrl = `${SITE_ORIGIN}/api/email/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}&type=streak`;
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f1fa;font-family:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1c1530;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1fa;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #e5ddf7;">
        <tr>
          <td style="background:#6450a5;padding:24px 28px;color:#ffffff;">
            <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#ddd2ff;">Someone Should Fix This</div>
            <div style="margin-top:8px;font-size:26px;font-weight:800;line-height:1.15;">Keep your streak alive 🔥</div>
          </td>
        </tr>
        <tr>
          <td style="padding:28px;">
            <p style="margin:0 0 16px;font-size:18px;font-weight:700;line-height:1.35;color:#1c1530;">
              Your 🔥 ${streak}-day streak ends at midnight – spot one problem to keep it.
            </p>
            <p style="margin:0 0 24px;font-size:15px;line-height:1.55;color:#554c6e;">
              It only takes one swipe to keep your momentum going. Jump in, see what people are spotting today, and keep your run intact.
            </p>
            <table role="presentation" cellpadding="0" cellspacing="0">
              <tr>
                <td style="border-radius:999px;background:#5b21b6;">
                  <a href="${ctaUrl}" style="display:inline-block;padding:14px 26px;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">Spot a problem &rarr;</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:18px 28px 24px;border-top:1px solid #eee8fa;font-size:12px;line-height:1.5;color:#6b6480;">
            You're receiving this because you enabled streak reminders on Someone Should Fix This.<br>
            <a href="${unsubUrl}" style="color:#5b21b6;text-decoration:underline;">Unsubscribe or manage email preferences</a>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  const text = `${subject}\n\nIt only takes one swipe to keep your momentum going.\n\nSpot a problem: ${ctaUrl}\n\nManage preferences or unsubscribe: ${unsubUrl}`;
  return { subject, html, text, unsubUrl };
}

Deno.serve(async (req) => {
  const cronSecret = Deno.env.get("CRON_SECRET");
  const authHeader = req.headers.get("authorization") || "";
  if (!cronSecret || !authHeader.startsWith("Bearer ") || !timingSafeEqual(authHeader.slice(7), cronSecret)) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json" } });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendKey = Deno.env.get("RESEND_API_KEY");
  if (!supabaseUrl || !serviceKey || !resendKey) {
    return new Response(JSON.stringify({ error: "not_configured" }), { status: 503, headers: { "content-type": "application/json" } });
  }

  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const now = new Date();

  const pageSize = 1000;
  const subscribers = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data: page, error } = await supabase
      .from("subscribers")
      .select("id,email,user_id,unsubscribe_token,timezone,last_streak_email_date")
      .eq("confirmed", true)
      .eq("subscribed_streak", true)
      .not("user_id", "is", null)
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) {
      return new Response(JSON.stringify({ error: "db_error" }), { status: 500, headers: { "content-type": "application/json" } });
    }
    if (!page || page.length === 0) break;
    subscribers.push(...page);
    if (page.length < pageSize) break;
  }

  let checked = 0;
  let sent = 0;
  let skipped = 0;

  for (const sub of subscribers || []) {
    checked++;
    let tz = sub.timezone;
    if (!tz && sub.user_id) {
      const { data: userRow } = await supabase.from("users").select("timezone").eq("id", sub.user_id).maybeSingle();
      tz = userRow?.timezone || "UTC";
    }
    const { hour, dateStr, localDay } = localTimeParts(now, tz || "UTC");
    if (hour !== 19 || sub.last_streak_email_date === dateStr) {
      skipped++;
      continue;
    }

    const { data: activityRows } = await supabase
      .from("account_activity")
      .select("snapshot")
      .eq("user_id", sub.user_id);

    const progress = summarizeProgress((activityRows || []).map((r) => r.snapshot as ActivitySnapshot), localDay);
    if (progress.streak < 3 || progress.seenToday > 0) {
      skipped++;
      continue;
    }

    const { subject, html, text, unsubUrl } = renderStreakEmail(progress.streak, sub.unsubscribe_token, dateStr);
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${resendKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [sub.email],
        subject,
        html,
        text,
        headers: {
          "List-Unsubscribe": `<${unsubUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        }
      })
    });

    if (resp.ok) {
      const payload = await resp.json().catch(() => ({}));
      await supabase.from("subscribers").update({ last_streak_email_date: dateStr, updated_at: now.toISOString() }).eq("id", sub.id);
      await supabase.from("email_events").insert({
        resend_id: payload?.id || null,
        email_type: "streak",
        subscriber_id: sub.id,
        campaign_key: `streak-${dateStr}`,
        event_type: "sent",
        metadata: { streak: progress.streak }
      });
      sent++;
    }
  }

  return new Response(JSON.stringify({ ok: true, checked, sent, skipped }), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
});
