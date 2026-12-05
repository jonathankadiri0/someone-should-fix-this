"use strict";

const crypto = require("node:crypto");
const store = require("./store");
const auth = require("./auth");
const signupCard = require("./signup-card");
const resend = require("./resend");
const emailStore = require("./email-store");
const { allowMethods, checkMutation, clientIp, fail, readJsonOrFail, send } = require("./http");
const { safeReturn } = require("./oauth");

const CODE_MINUTES = 10;
const RATE_WINDOW_SECONDS = 60 * 60;
const MAX_ATTEMPTS = 5;
const SUBJECT = "Your sign-in code for Someone Should Fix This";
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function configured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.AUTH_EMAIL_FROM);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function challengeKey(challenge) {
  return `auth:email:code:${sha256(challenge)}`;
}

function nameKey(req, token) {
  return `auth:email:name:${sha256(`${req.headers.origin}:${token}`)}`;
}

function codeHash(req, challenge, code) {
  return crypto.createHmac("sha256", process.env.RESEND_API_KEY)
    .update(`ssft:email-code:${req.headers.origin}:${challenge}:${code}`).digest("hex");
}

function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email) ? email : null;
}

async function deliver(email, code) {
  const instruction = "Enter this code in the tab where you started signing in.";
  const expiry = `It expires in ${CODE_MINUTES} minutes and works only once.`;
  const ignore = "Didn’t ask for a code? You can ignore this email.";
  await resend.sendEmail({
    from: process.env.AUTH_EMAIL_FROM,
    to: [email],
    subject: SUBJECT,
    html: `<!doctype html>
<html lang="en">
<body style="margin:0;background:#faf9fd;color:#292b26;font-family:'DM Sans',Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#faf9fd;">
    <tr><td align="center" style="padding:24px 16px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;border:1px solid #eae8ef;border-top:4px solid #6450a5;border-radius:16px;background:#fff;text-align:left;">
        <tr><td style="padding:26px 24px;">
          <p style="margin:0 0 16px;color:#6450a5;font-weight:bold;font-size:13px;">Someone Should Fix This</p>
          <h1 style="margin:0 0 12px;font:700 28px/1.15 'Bricolage Grotesque','DM Sans',Arial,sans-serif;">Your sign-in code</h1>
          <p style="margin:0 0 18px;font-size:15px;line-height:1.6;">${instruction}</p>
          <p style="margin:0 0 18px;padding:16px;border-radius:12px;background:#eee9fb;color:#514087;text-align:center;font:bold 32px/1.2 'Courier New',monospace;letter-spacing:0.2em;">${code}</p>
          <p style="margin:0 0 8px;font-size:14px;line-height:1.6;color:#6b6d62;">${expiry}</p>
          <p style="margin:0;font-size:14px;line-height:1.6;color:#6b6d62;">${ignore}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`,
    text: `${SUBJECT}\n\n${code}\n\n${instruction} ${expiry}\n\n${ignore}`
  });
}

async function requestCode(req, res) {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const email = normalizeEmail(body.email);
  if (!email) return fail(res, 400, "invalid_email");
  if (!(await store.underLimit(`auth:email:ip:${clientIp(req)}`, 20, RATE_WINDOW_SECONDS))) {
    return fail(res, 429, "rate_limited");
  }
  const weeklyOptIn = body.weeklyOptIn === true;
  const timezone = emailStore.validTimezone(body.timezone) ? body.timezone : null;

  const challenge = crypto.randomBytes(32).toString("base64url");
  const subject = sha256(email);
  const origin = req.headers.origin;
  if (await store.underLimit(`auth:email:address:${subject}`, 5, RATE_WINDOW_SECONDS)) {
    const { replaces } = body;
    let previousKey;
    let previousHash;
    if (typeof replaces === "string" && CHALLENGE_PATTERN.test(replaces)) {
      const key = challengeKey(replaces);
      const previous = JSON.parse(await store.redis("GET", key));
      if (previous?.subject === subject && previous.origin === origin) {
        previousKey = key;
        previousHash = previous.codeHash;
      }
    }
    let code;
    do { code = String(crypto.randomInt(1000000)).padStart(6, "0"); }
    while (previousHash && codeHash(req, replaces, code) === previousHash);
    await store.redis("SET", challengeKey(challenge), JSON.stringify({
      subject, origin, returnTo: safeReturn(body.return), codeHash: codeHash(req, challenge, code), attempts: 0,
      ...(weeklyOptIn ? { email, weeklyOptIn: true } : {}),
      ...(timezone ? { timezone } : {})
    }), "EX", CODE_MINUTES * 60);
    try {
      await deliver(email, code);
    } catch {
      console.error("Email sign-in: delivery failed");
      return send(res, 202, { challenge });
    }
    if (previousKey) await store.redis("DEL", previousKey);
  } else {
    await store.redis("SET", challengeKey(challenge), JSON.stringify({ origin, attempts: 0 }), "EX", CODE_MINUTES * 60);
  }
  send(res, 202, { challenge });
}

async function verifyCode(req, res) {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  if (Object.hasOwn(body, "nameToken")) return finishWithName(req, res, body);
  const { challenge, code } = body;
  const invalid = () => fail(res, 400, "invalid_email_code");
  if (typeof challenge !== "string" || !CHALLENGE_PATTERN.test(challenge) ||
      typeof code !== "string" || !/^[0-9]{6}$/.test(code)) return invalid();
  if (!(await store.underLimit(`auth:email:verify:${clientIp(req)}`, 30, 600))) {
    return fail(res, 429, "too_many_attempts");
  }

  const [result, value] = await store.redis("EVAL", `
    local current = redis.call("GET", KEYS[1])
    if not current then return {"email_code_expired"} end
    local record = cjson.decode(current)
    if record.origin and record.origin ~= ARGV[3] then return {"invalid_email_code"} end
    if record.exhausted then return {"email_code_exhausted"} end
    if record.codeHash == ARGV[1] then
      redis.call("DEL", KEYS[1])
      return {"verified", current}
    end
    record.attempts = record.attempts + 1
    local attemptsLeft = tonumber(ARGV[2]) - record.attempts
    if attemptsLeft <= 0 then
      redis.call("SET", KEYS[1], cjson.encode({exhausted = true, origin = ARGV[3]}), "KEEPTTL")
      return {"email_code_exhausted"}
    end
    redis.call("SET", KEYS[1], cjson.encode(record), "KEEPTTL")
    return {"invalid_email_code", attemptsLeft}
  `, 1, challengeKey(challenge), codeHash(req, challenge, code), MAX_ATTEMPTS, req.headers.origin);
  if (result !== "verified") {
    if (result === "invalid_email_code" && value !== undefined) {
      return send(res, 400, { error: result, attemptsLeft: value });
    }
    return fail(res, 400, result);
  }
  const { subject, returnTo, email, weeklyOptIn, timezone } = JSON.parse(value);
  const signIn = { subject, returnTo, email, weeklyOptIn, timezone };
  const name = await auth.emailSignInName(subject);
  if (name) return startEmailSession(res, signIn, name);

  const nameToken = crypto.randomBytes(32).toString("base64url");
  await store.redis("SET", nameKey(req, nameToken), JSON.stringify(signIn), "EX", CODE_MINUTES * 60);
  send(res, 200, { nameToken });
}

async function finishWithName(req, res, { nameToken, name }) {
  if (typeof nameToken !== "string" || !CHALLENGE_PATTERN.test(nameToken)) {
    return fail(res, 400, "email_name_expired");
  }
  const profile = auth.parseProfile({ name });
  if (!profile?.name || profile.name.includes("\0") || !profile.name.isWellFormed()) {
    return fail(res, 400, "invalid_name");
  }
  const stored = await store.redis("GETDEL", nameKey(req, nameToken));
  if (!stored) return fail(res, 400, "email_name_expired");
  await startEmailSession(res, JSON.parse(stored), profile.name);
}

async function startEmailSession(res, { subject, returnTo, email, weeklyOptIn, timezone }, name) {
  const userId = await auth.upsertUser({ provider: "email", subject, name });
  if (timezone) {
    try { await emailStore.saveUserTimezone(userId, timezone); } catch {}
  }
  if (weeklyOptIn && email) {
    try {
      await emailStore.upsertSubscriber({
        email,
        userId,
        subscribedWeekly: true,
        confirmed: true,
        timezone,
        consentGivenAt: new Date().toISOString()
      });
    } catch {}
  }
  await auth.startSession(res, userId);
  send(res, 200, { returnTo: await signupCard.completed(safeReturn(returnTo), "email") });
}

module.exports = { configured, requestCode, verifyCode };
