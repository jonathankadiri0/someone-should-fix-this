"use strict";

const RESEND_URL = "https://api.resend.com/emails";
const DEFAULT_FROM = "Someone Should Fix This <hello@someoneshouldfix.com>";

function configured() {
  return Boolean(process.env.RESEND_API_KEY);
}

function defaultFrom() {
  return process.env.EMAIL_FROM || process.env.AUTH_EMAIL_FROM || DEFAULT_FROM;
}

async function sendEmail({ from, to, subject, html, text, headers, tags }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY is not configured");
  const payload = {
    from: from || defaultFrom(),
    to: Array.isArray(to) ? to : [to],
    subject,
    html,
    text
  };
  if (headers && Object.keys(headers).length) payload.headers = headers;
  if (Array.isArray(tags) && tags.length) payload.tags = tags;

  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error(`Resend send failed (${response.status})`);
  try {
    return await response.json();
  } catch {
    return { id: null };
  }
}

module.exports = { configured, defaultFrom, sendEmail, DEFAULT_FROM };
