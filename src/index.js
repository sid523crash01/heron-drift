/* Heron Drift server: accounts, saved robots and the live sky.
   One Durable Object ("World") holds the database and every open connection. */
import { DurableObject } from "cloudflare:workers";
import { smtp, brevo } from "./mail.js";

const DAY = 86400e3, SESSION = 60 * DAY, CODE_LIFE = 15 * 60e3, MAX_SAVE = 49152, MAX_MSG = 4096, MAX_PLAYERS = 60, MAIL_GAP = 45e3, MAIL_HOUR = 6, MAIL_DAY = 280;
const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const hash = async (pass, salt) => {
  const key = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256));
};
const code6 = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
const mailOk = (e) => typeof e === "string" && e.length <= 200 && /^[\x21-\x7e]+$/.test(e) && /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(e);
const reply = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const fail = (msg, status = 400) => reply({ error: msg }, status);

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    // Only this site's own pages may change anything or open the live connection.
    if (req.method !== "GET" || url.pathname === "/api/live") {
      const from = req.headers.get("origin");
      if (!from || new URL(from).host !== url.host) return fail("Wrong origin.", 403);
    }
    return env.WORLD.get(env.WORLD.idFromName("world")).fetch(req);
  },
};

export class World extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, pass TEXT NOT NULL, ok INTEGER NOT NULL, made INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT NOT NULL, ends INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS saves(uid TEXT PRIMARY KEY, body TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS codes(email TEXT PRIMARY KEY, code TEXT NOT NULL, ends INTEGER NOT NULL, tries INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mails(email TEXT NOT NULL, at INTEGER NOT NULL);`);
    this.hits = new Map();
    this.last = new Map();
  }
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0]; }
  /* at most n tries per key in a time window */
  limited(key, n, ms) {
    const now = Date.now(), h = (this.hits.get(key) || []).filter((t) => now - t < ms);
    if (this.hits.size > 5000) this.hits.clear();
    h.push(now); this.hits.set(key, h);
    return h.length > n;
  }
  get mail() { const e = this.env; return !!(e.BREVO_API_KEY || e.GMAIL_USER && e.GMAIL_APP_PASSWORD || e.RESEND_API_KEY && e.MAIL_FROM); }
  /* emails a fresh code. key keeps a sign-in code from being used to delete an account, and the other way round */
  async send(email, key, why) {
    const now = Date.now();
    this.sql.exec("DELETE FROM mails WHERE at<?", now - DAY);
    const m = this.one("SELECT COUNT(*) n, MAX(at) t FROM mails WHERE email=? AND at>?", key, now - 3600e3);
    if (m.t && now - m.t < MAIL_GAP) return reply({ error: "We just sent you a code. Check your inbox and spam folder.", sent: true }, 429);
    if (m.n >= MAIL_HOUR) return fail("Too many codes for this email. Try again in an hour.", 429);
    if (this.one("SELECT COUNT(*) n FROM mails").n >= MAIL_DAY) return fail("Too many codes were sent today. Try again tomorrow.", 429);
    const code = code6(), mark = await sha(key + code);
    this.sql.exec("INSERT INTO mails VALUES(?,?)", key, now);
    this.sql.exec("INSERT OR REPLACE INTO codes VALUES(?,?,?,0)", key, mark, now + CODE_LIFE);
    const text = `Your code to ${why} is ${code}\n\nIt works once, for 15 minutes. Never share it.\nIf you did not ask for it, you can ignore this email.`, subject = `${code} is your Heron Drift code`;
    const html = `<div style="font:16px/1.5 Arial,sans-serif;color:#14171c;max-width:420px"><p>Your code to ${why}:</p><p style="font-size:34px;letter-spacing:8px;margin:18px 0"><b>${code}</b></p><p>It works once, for 15 minutes. Never share it.</p><p style="color:#666;font-size:14px">If you did not ask for it, you can ignore this email.</p></div>`;
    try {
      if (this.env.BREVO_API_KEY) await brevo(this.env, email, subject, text, html);
      else if (this.env.GMAIL_USER && this.env.GMAIL_APP_PASSWORD) await smtp(this.env, email, subject, text, html);
      else { const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: "Bearer " + this.env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: this.env.MAIL_FROM, to: [email], subject, text, html }) }); if (!r.ok) throw new Error("resend " + r.status); }
      return reply({ need: "code" });
    } catch (x) {
      console.log("mail failed:", x.message);
      this.sql.exec("DELETE FROM codes WHERE email=? AND code=?", key, mark);
      this.sql.exec("DELETE FROM mails WHERE email=? AND at=?", key, now);
      return fail(/^to /.test(x.message) ? "That email address was refused. Check the spelling." : /^login /.test(x.message) ? "The code could not be sent. The game's mail account needs attention." : "The code could not be sent. Try again soon.", 502);
    }
  }
  async checkCode(email, code) {
    const c = this.one("SELECT * FROM codes WHERE email=?", email);
    if (!c || c.ends < Date.now() || c.tries >= 5) return false;
    this.sql.exec("UPDATE codes SET tries=tries+1 WHERE email=?", email);
    if (!same(c.code, await sha(email + String(code || "").trim()))) return false;
    this.sql.exec("DELETE FROM codes WHERE email=?", email);
    return true;
  }
  async session(uid) {
    const t = rand(32), now = Date.now();
    this.sql.exec("DELETE FROM sessions WHERE ends<?", now);
    this.sql.exec("INSERT INTO sessions VALUES(?,?,?)", await sha(t), uid, now + SESSION);
    return { "set-cookie": `hd=${t}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION / 1000}` };
  }
  async who(req) {
    const t = /(?:^|;\s*)hd=([0-9a-f]{64})/.exec(req.headers.get("cookie") || "")?.[1];
    if (!t) return null;
    const token = await sha(t), s = this.one("SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.uid WHERE s.token=? AND s.ends>?", token, Date.now());
    return s ? { ...s, token } : null;
  }
  async fetch(req) {
    const path = new URL(req.url).pathname.slice(5), ip = req.headers.get("cf-connecting-ip") || "local";
    if (path === "live") return this.live(req);
    const me = await this.who(req);
    if (req.method === "GET") {
      if (path !== "me") return fail("Not found.", 404);
      if (!me) return reply({ user: null, mail: this.mail });
      const s = this.one("SELECT body FROM saves WHERE uid=?", me.id);
      return reply({ user: { id: me.id, email: me.email }, mail: this.mail, save: s ? JSON.parse(s.body) : null });
    }
    if (req.method !== "POST") return fail("Not found.", 404);
    const text = await req.text();
    if (text.length > MAX_SAVE) return fail("Too large.", 413);
    let b; try { b = JSON.parse(text || "{}"); } catch { return fail("Bad request."); }
    if (!b || typeof b !== "object" || Array.isArray(b)) return fail("Bad request.");

    if (path === "save") {
      if (!me) return fail("Sign in first.", 401);
      if (this.limited("s" + me.id, 40, 60e3)) return fail("Too many saves.", 429);
      this.sql.exec("INSERT OR REPLACE INTO saves VALUES(?,?,?)", me.id, JSON.stringify(b), Date.now());
      return reply({ ok: true });
    }
    if (path === "logout") {
      if (me) { this.sql.exec("DELETE FROM sessions WHERE token=?", me.token); this.kick(me.id); }
      return reply({ ok: true }, 200, { "set-cookie": "hd=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
    }
    // Everything below handles passwords or codes, so guessing is slowed down.
    if (this.limited("i" + ip, 30, 10 * 60e3)) return fail("Too many tries. Wait ten minutes.", 429);
    if (path === "delete") {
      if (!me) return fail("Sign in first.", 401);
      const u = this.one("SELECT * FROM users WHERE id=?", me.id), key = "delete " + u.email;
      if (this.mail) {
        if (!b.code) return this.send(u.email, key, "delete your Heron Drift account");
        if (!(await this.checkCode(key, b.code))) return fail("That code is wrong or too old.", 403);
      } else if (!same(u.pass, await hash(String(b.pass || "").slice(0, 200), u.salt))) return fail("That password is not right.", 403);
      for (const [t, k, v] of [["saves", "uid", me.id], ["sessions", "uid", me.id], ["codes", "email", u.email], ["codes", "email", key], ["users", "id", me.id]]) this.sql.exec(`DELETE FROM ${t} WHERE ${k}=?`, v);
      this.kick(me.id);
      return reply({ ok: true }, 200, { "set-cookie": "hd=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
    }
    const email = String(b.email || "").trim().toLowerCase(), pass = String(b.pass || "");
    if (!mailOk(email)) return fail("Enter a full email address.");
    if (this.limited("e" + email, 20, 10 * 60e3)) return fail("Too many tries. Wait ten minutes.", 429);
    if (this.mail) {
      // With mail connected, a code is the only way in. A new address gets an account when its code is confirmed.
      if (path === "code") return this.send(email, email, "sign in to Heron Drift");
      if (path !== "verify") return fail("Sign in with a code from your email. Reload the page to see the new screen.", 410);
      if (!(await this.checkCode(email, b.code))) return fail("That code is wrong or too old.", 401);
      const u = this.one("SELECT * FROM users WHERE email=?", email), id = u?.id || rand(12);
      if (!u) this.sql.exec("INSERT INTO users VALUES(?,?,?,?,2,?)", id, email, rand(16), rand(32), Date.now());
      else if (u.ok !== 2) {
        // First proof that this person owns the address: retire the old password and any session opened with it.
        this.sql.exec("UPDATE users SET salt=?,pass=?,ok=2 WHERE id=?", rand(16), rand(32), id);
        this.sql.exec("DELETE FROM sessions WHERE uid=?", id);
        this.kick(id);
      }
      return reply({ user: { id, email } }, 200, await this.session(id));
    }
    const goodPass = pass.length >= 8 && pass.length <= 200;
    const old = this.one("SELECT * FROM users WHERE email=?", email);
    if (path === "register") {
      if (!goodPass) return fail("Use a password of at least 8 characters.");
      if (old) return fail("That email already has an account. Sign in instead.", 409);
      const salt = rand(16), p = await hash(pass, salt), id = rand(12);
      if (this.one("SELECT id FROM users WHERE email=?", email)) return fail("That email already has an account. Sign in instead.", 409);
      this.sql.exec("INSERT INTO users VALUES(?,?,?,?,1,?)", id, email, salt, p, Date.now());
      return reply({ user: { id, email } }, 200, await this.session(id));
    }
    if (path === "login") {
      const p = await hash(pass.slice(0, 200), old?.salt || "none");
      if (!old || !same(old.pass, p)) return fail("Email or password is not right.", 401);
      return reply({ user: { id: old.id, email } }, 200, await this.session(old.id));
    }
    return fail("Not found.", 404);
  }

  /* ---- live sky: each page sends its own latest state, everyone else receives it ---- */
  async live(req) {
    if (req.headers.get("upgrade") !== "websocket") return fail("Expected a live connection.", 426);
    const me = await this.who(req);
    if (!me) return fail("Sign in first.", 401);
    if (this.ctx.getWebSockets().length >= MAX_PLAYERS) return fail("The sky is full.", 503);
    const [client, server] = Object.values(new WebSocketPair());
    const peer = rand(6);
    this.ctx.acceptWebSocket(server, [me.id]);
    server.serializeAttachment({ peer });
    server.send(JSON.stringify({ you: peer }));
    for (const [id, text] of this.last) server.send(text);
    return new Response(null, { status: 101, webSocket: client });
  }
  tell(text, not) { for (const w of this.ctx.getWebSockets()) if (w !== not) try { w.send(text); } catch {} }
  kick(uid) { for (const w of this.ctx.getWebSockets(uid)) try { w.close(4001, "signed out"); } catch {} }
  webSocketMessage(ws, msg) {
    const { peer } = ws.deserializeAttachment() || {};
    if (!peer || typeof msg !== "string" || msg.length > MAX_MSG) return;
    const now = Date.now(), r = (ws.rate ||= { t: now, n: 0 });
    if (now - r.t > 1000) { r.t = now; r.n = 0; }
    if (++r.n > 50) return;
    let state; try { state = JSON.parse(msg); } catch { return; }
    if (!state || typeof state !== "object" || Array.isArray(state)) return;
    const text = JSON.stringify({ from: peer, state });
    this.last.set(peer, text);
    this.tell(text, ws);
  }
  gone(ws) {
    const { peer } = ws.deserializeAttachment() || {};
    if (peer && this.last.delete(peer) | 1) this.tell(JSON.stringify({ gone: peer }), ws);
  }
  webSocketClose(ws, code) { this.gone(ws); try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {} }
  webSocketError(ws) { this.gone(ws); }
}
