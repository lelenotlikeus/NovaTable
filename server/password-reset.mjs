import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

const lifetimeMs = 15 * 60_000;
const digest = (code) => createHash("sha256").update(code).digest();
const logoCid = "novatable-logo@getnovatable.com";

export function resetEmail(value) {
  if (typeof value !== "string" || value.length > 254) return null;
  const email = value.trim().toLowerCase();
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) ? email : null;
}

export function resetMessage(code, logo) {
  const subject = "Reset your NovaTable password";
  const instructions = "Enter this code in the NovaTable app. It expires in 15 minutes.";
  const ignore = "If you did not request a reset, ignore this email.";
  const text = `Your NovaTable reset code: ${code}\n\n${instructions} ${ignore}`;
  if (!logo) return { subject, text };
  return {
    subject, text,
    html: `<!doctype html>
<html lang="en"><body style="margin:0;background:#ffffff;color:#17241b;font:16px/1.55 Arial,sans-serif">
  <div style="max-width:480px;margin:auto;padding:24px">
    <img src="cid:${logoCid}" width="56" height="56" alt="NovaTable" style="display:block">
    <h1 style="margin:16px 0 8px;font-size:24px;line-height:1.2">Reset your password</h1>
    <p style="margin:0 0 12px">${instructions}</p>
    <p style="margin:0 0 16px"><strong style="display:inline-block;padding:8px 12px;background:#edf2ed;color:#17241b;font:700 19px/1.3 monospace">${code}</strong></p>
    <p style="margin:0">${ignore}</p>
  </div>
</body></html>`,
    attachments: [{ filename: "novatable-logo.png", contentType: "image/png", content: logo, cid: logoCid }]
  };
}

export async function smtpSender(env = process.env) {
  const host = env.NOVATABLE_SMTP_HOST;
  const user = env.NOVATABLE_SMTP_USER;
  const pass = env.NOVATABLE_SMTP_PASSWORD;
  const from = resetEmail(env.NOVATABLE_SMTP_FROM);
  if (!host || !user || !pass || !from) return null;
  try {
    const { default: nodemailer } = await import("nodemailer");
    const port = Number(env.NOVATABLE_SMTP_PORT || 587);
    const secure = port === 465 || env.NOVATABLE_SMTP_SECURE === "1";
    const transport = nodemailer.createTransport({
      host, port, secure, requireTLS: !secure, auth: { user, pass },
      connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 12_000
    });
    let logo;
    try { logo = readFileSync(new URL("./email-logo.png", import.meta.url)); }
    catch { console.warn("NovaTable password recovery: sending plain text because the email logo is unavailable."); }
    return (address, code) => transport.sendMail({
      from: { name: "NovaTable", address: from }, to: { name: "", address },
      ...resetMessage(code, logo)
    });
  } catch {
    console.error("NovaTable password recovery: SMTP transport is unavailable.");
    return null;
  }
}

export function createPasswordReset(deliver, now = Date.now) {
  // shortcut: pending codes and rate limits reset on restart; persist them if multiple API instances share accounts.
  const pending = new Map();
  let windowUntil = 0, sends = 0;
  return {
    async request(id, email) {
      const stamp = now();
      for (const [userId, entry] of pending) if (entry.expires <= stamp) pending.delete(userId);
      const previous = pending.get(id);
      if (previous?.email === email && previous.sentAt + 60_000 > stamp) return;
      if (stamp >= windowUntil) { windowUntil = stamp + 60_000; sends = 0; }
      if (sends >= 30) return;
      sends++;
      const code = randomBytes(8).toString("hex").toUpperCase();
      const entry = { email, hash: digest(code), sentAt: stamp, expires: stamp + lifetimeMs };
      pending.set(id, entry);
      try { await deliver(email, code); }
      catch (cause) {
        if (pending.get(id) === entry) {
          if (previous) pending.set(id, { ...previous, sentAt: stamp });
          else pending.set(id, { ...entry, hash: null });
        }
        throw cause;
      }
    },
    matches(id, email, code) {
      const entry = pending.get(id);
      return Boolean(entry?.hash && entry.email === email && entry.expires > now()
        && typeof code === "string" && /^[a-f0-9]{16}$/i.test(code) && timingSafeEqual(entry.hash, digest(code.toUpperCase())));
    },
    clear(id) { pending.delete(id); }
  };
}
