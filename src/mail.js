/* Sends one short email through a Gmail account (or any mail server with secure SMTP on port 465). */
import { connect } from "cloudflare:sockets";
const b64 = (s) => { let o = ""; for (const x of new TextEncoder().encode(s)) o += String.fromCharCode(x); return btoa(o); };

export async function smtp(env, to, subject, text, html) {
  const user = env.GMAIL_USER.trim(), pass = env.GMAIL_APP_PASSWORD.replace(/\s/g, ""), host = env.SMTP_HOST || "smtp.gmail.com", port = Number(env.SMTP_PORT || 465);
  // Mail is always encrypted. The one exception is a test server on this same machine.
  const s = connect({ hostname: host, port }, { secureTransport: host === "127.0.0.1" ? "off" : "on", allowHalfOpen: false });
  const w = s.writable.getWriter(), r = s.readable.getReader(), dec = new TextDecoder(); let buf = "", timer;
  const answer = async () => { for (;;) { const m = /^(?:\d{3}-.*\r?\n)*(\d{3})(?: .*)?\r?\n/.exec(buf); if (m) { buf = buf.slice(m[0].length); return +m[1]; }
    const { value, done } = await r.read(); if (done) throw new Error("closed"); buf += dec.decode(value, { stream: true }); if (buf.length > 65536) throw new Error("reply"); } };
  const say = async (line, want, step) => { if (line !== null) await w.write(new TextEncoder().encode(line + "\r\n")); const c = await answer(); if (c !== want) throw new Error(step + " " + c); };
  const edge = "hd" + crypto.randomUUID(), part = (type, body) => `--${edge}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(body).replace(/.{76}/g, "$&\r\n")}\r\n`;
  const talk = async () => {
    await say(null, 220, "hello"); await say("EHLO heron-drift", 250, "hello");
    await say("AUTH PLAIN " + b64(`\0${user}\0${pass}`), 235, "login");
    await say(`MAIL FROM:<${user}>`, 250, "from"); await say(`RCPT TO:<${to}>`, 250, "to"); await say("DATA", 354, "data");
    await say([`From: Heron Drift <${user}>`, `To: <${to}>`, `Subject: ${subject}`, `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`, `Message-ID: <${crypto.randomUUID()}@${user.split("@")[1]}>`, "Auto-Submitted: auto-generated", "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${edge}"`, "", part("text/plain", text) + part("text/html", html) + `--${edge}--`, "."].join("\r\n"), 250, "send");
    w.write(new TextEncoder().encode("QUIT\r\n")).catch(() => {});
  };
  try { await Promise.race([talk(), new Promise((_, no) => { timer = setTimeout(() => no(new Error("timeout")), 15000); })]); }
  finally { clearTimeout(timer); s.closed?.catch(() => {}); s.close().catch(() => {}); }
}

/* Sends through Brevo with only an API key. The sender is MAIL_FROM, or else the address the Brevo account has confirmed. */
let from = null;
export async function brevo(env, to, subject, text, html) {
  const api = (env.BREVO_URL || "https://api.brevo.com") + "/v3/", headers = { "api-key": env.BREVO_API_KEY.trim(), "content-type": "application/json", accept: "application/json" };
  const call = async (path, body) => { const r = await fetch(api + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((r.status === 401 || r.status === 403 ? "login " : "brevo ") + r.status + " " + String(j.message || "").slice(0, 200)); return j; };
  const email = env.MAIL_FROM?.replace(/^.*<|>.*$/g, "").trim() || (from ||= (await call("senders")).senders?.find((x) => x.active)?.email);
  if (!email) throw new Error("login no confirmed sender");
  await call("smtp/email", { sender: { name: "Heron Drift", email }, to: [{ email: to }], subject, textContent: text, htmlContent: html });
}
