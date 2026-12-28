/* Heron Drift server: accounts, saved robots and the live sky.
   One Durable Object ("World") holds the database and every open connection. */
import { DurableObject } from "cloudflare:workers";

const DAY = 86400e3, SESSION = 60 * DAY, CODE_LIFE = 15 * 60e3, MAX_SAVE = 49152, MAX_MSG = 4096, MAX_PLAYERS = 60;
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
const mailOk = (e) => typeof e === "string" && e.length <= 200 && /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(e);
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
      CREATE TABLE IF NOT EXISTS codes(email TEXT PRIMARY KEY, code TEXT NOT NULL, ends INTEGER NOT NULL, tries INTEGER NOT NULL);`);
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
  get mail() { return !!(this.env.RESEND_API_KEY && this.env.MAIL_FROM); }
  async send(email, subject) {
    const code = code6();
    this.sql.exec("INSERT OR REPLACE INTO codes VALUES(?,?,?,0)", email, await sha(email + code), Date.now() + CODE_LIFE);
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: "Bearer " + this.env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: this.env.MAIL_FROM, to: [email], subject, text: `Your Heron Drift code is ${code}\n\nIt works for 15 minutes. If you did not ask for it, you can ignore this email.` }) });
    if (!r.ok) console.log("mail failed", r.status);
    return r.ok;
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
      if (!me) return reply({ user: null });
      const s = this.one("SELECT body FROM saves WHERE uid=?", me.id);
      return reply({ user: { id: me.id, email: me.email }, save: s ? JSON.parse(s.body) : null });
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
      const u = this.one("SELECT * FROM users WHERE id=?", me.id);
      if (!same(u.pass, await hash(String(b.pass || "").slice(0, 200), u.salt))) return fail("That password is not right.", 403);
      for (const [t, k, v] of [["saves", "uid", me.id], ["sessions", "uid", me.id], ["codes", "email", u.email], ["users", "id", me.id]]) this.sql.exec(`DELETE FROM ${t} WHERE ${k}=?`, v);
      this.kick(me.id);
      return reply({ ok: true }, 200, { "set-cookie": "hd=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
    }
    const email = String(b.email || "").trim().toLowerCase(), pass = String(b.pass || "");
    if (!mailOk(email)) return fail("Enter a full email address.");
    if (this.limited("e" + email, 10, 10 * 60e3)) return fail("Too many tries. Wait ten minutes.", 429);
    const goodPass = pass.length >= 8 && pass.length <= 200;
    const old = this.one("SELECT * FROM users WHERE email=?", email);

    if (path === "register") {
      if (!goodPass) return fail("Use a password of at least 8 characters.");
      if (old?.ok) return fail("That email already has an account. Sign in instead.", 409);
      const salt = rand(16), p = await hash(pass, salt), id = old?.id || rand(12);
      if (this.one("SELECT ok FROM users WHERE email=?", email)?.ok) return fail("That email already has an account. Sign in instead.", 409);
      this.sql.exec("INSERT OR REPLACE INTO users VALUES(?,?,?,?,?,?)", id, email, salt, p, this.mail ? 0 : 1, Date.now());
      if (!this.mail) return reply({ user: { id, email } }, 200, await this.session(id));
      return (await this.send(email, "Your Heron Drift code")) ? reply({ need: "code" }) : fail("The code could not be sent. Try again soon.", 502);
    }
    if (path === "login") {
      const p = await hash(pass.slice(0, 200), old?.salt || "none");
      if (!old || !same(old.pass, p)) return fail("Email or password is not right.", 401);
      if (!old.ok) return (await this.send(email, "Your Heron Drift code")) ? reply({ need: "code" }) : fail("The code could not be sent. Try again soon.", 502);
      return reply({ user: { id: old.id, email } }, 200, await this.session(old.id));
    }
    if (path === "verify") {
      if (!old || !(await this.checkCode(email, b.code))) return fail("That code is wrong or too old.", 401);
      this.sql.exec("UPDATE users SET ok=1 WHERE id=?", old.id);
      return reply({ user: { id: old.id, email } }, 200, await this.session(old.id));
    }
    if (path === "forgot") {
      if (!this.mail) return fail("Password reset by email is not set up on this site yet.");
      if (old) await this.send(email, "Reset your Heron Drift password");
      return reply({ need: "reset" });
    }
    if (path === "reset") {
      if (!goodPass) return fail("Use a password of at least 8 characters.");
      if (!old || !(await this.checkCode(email, b.code))) return fail("That code is wrong or too old.", 401);
      const salt = rand(16);
      this.sql.exec("UPDATE users SET salt=?,pass=?,ok=1 WHERE id=?", salt, await hash(pass, salt), old.id);
      this.sql.exec("DELETE FROM sessions WHERE uid=?", old.id);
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
