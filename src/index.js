/* Heron Drift server: accounts, saved robots and the live sky.
   One Durable Object ("World") holds the database and every open connection. */
import { DurableObject } from "cloudflare:workers";

const DAY = 86400e3, SESSION = 60 * DAY, MAX_SAVE = 49152, MAX_MSG = 4096, MAX_PLAYERS = 60;
const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const hash = async (pass, salt) => {
  const key = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256));
};
// Backup codes use letters and digits that are hard to mix up, such as K7MP-2QXW-9TRA.
const ABC = "ABCDEFGHJKMNPQRSTVWXYZ23456789", clean = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 40);
const newCode = () => { let o = ""; while (o.length < 12) { const b = crypto.getRandomValues(new Uint8Array(1))[0]; if (b < 240) o += ABC[b % 30]; } return o.match(/.{4}/g).join("-"); };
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
      CREATE TABLE IF NOT EXISTS backups(uid TEXT PRIMARY KEY, salt TEXT NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL);
      DROP TABLE IF EXISTS codes; DROP TABLE IF EXISTS mails;`);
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
  /* makes a fresh backup code, replacing any older one. Only a scrambled copy is kept, so it can be shown once */
  async backup(uid) {
    const code = newCode(), salt = rand(16), h = await hash(clean(code), salt);
    this.sql.exec("INSERT OR REPLACE INTO backups VALUES(?,?,?,?)", uid, salt, h, Date.now());
    return code;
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
      return reply({ user: { id: me.id, email: me.email }, backup: !!this.one("SELECT uid FROM backups WHERE uid=?", me.id), save: s ? JSON.parse(s.body) : null });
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
    // Everything below handles passwords or backup codes, so guessing is slowed down.
    if (this.limited("i" + ip, 30, 10 * 60e3)) return fail("Too many tries. Wait ten minutes.", 429);
    if (path === "backup") {
      if (!me) return fail("Sign in first.", 401);
      return reply({ backup: await this.backup(me.id) });
    }
    if (path === "delete") {
      if (!me) return fail("Sign in first.", 401);
      const u = this.one("SELECT * FROM users WHERE id=?", me.id);
      if (!same(u.pass, await hash(String(b.pass || "").slice(0, 200), u.salt))) return fail("That password is not right.", 403);
      for (const [t, k, v] of [["saves", "uid", me.id], ["sessions", "uid", me.id], ["backups", "uid", me.id], ["users", "id", me.id]]) this.sql.exec(`DELETE FROM ${t} WHERE ${k}=?`, v);
      this.kick(me.id);
      return reply({ ok: true }, 200, { "set-cookie": "hd=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
    }
    const email = String(b.email || "").trim().toLowerCase(), pass = String(b.pass || "");
    if (!mailOk(email)) return fail("Enter a full email address.");
    if (this.limited("e" + email, 20, 10 * 60e3)) return fail("Too many tries. Wait ten minutes.", 429);
    const goodPass = pass.length >= 8 && pass.length <= 200;
    const old = this.one("SELECT * FROM users WHERE email=?", email);
    if (path === "register") {
      if (!goodPass) return fail("Use a password of at least 8 characters.");
      if (old) return fail("That email already has an account. Sign in instead.", 409);
      const salt = rand(16), p = await hash(pass, salt), id = rand(12);
      if (this.one("SELECT id FROM users WHERE email=?", email)) return fail("That email already has an account. Sign in instead.", 409);
      this.sql.exec("INSERT INTO users VALUES(?,?,?,?,1,?)", id, email, salt, p, Date.now());
      return reply({ user: { id, email }, backup: await this.backup(id) }, 200, await this.session(id));
    }
    if (path === "login") {
      const p = await hash(pass.slice(0, 200), old?.salt || "none");
      if (!old || !same(old.pass, p)) return fail("Email or password is not right.", 401);
      return reply({ user: { id: old.id, email } }, 200, await this.session(old.id));
    }
    if (path === "reset") {
      // A forgotten password is replaced with the backup code. The code then changes, and every other device is signed out.
      if (!goodPass) return fail("Use a password of at least 8 characters.");
      const k = old && this.one("SELECT * FROM backups WHERE uid=?", old.id), h = await hash(clean(b.code), k?.salt || "none");
      if (!k || !same(k.code, h)) return fail("Email or backup code is not right.", 401);
      const salt = rand(16), p = await hash(pass, salt);
      if (this.one("SELECT code FROM backups WHERE uid=?", old.id)?.code !== h) return fail("Email or backup code is not right.", 401);
      this.sql.exec("UPDATE users SET salt=?,pass=? WHERE id=?", salt, p, old.id);
      this.sql.exec("DELETE FROM sessions WHERE uid=?", old.id);
      this.sql.exec("DELETE FROM backups WHERE uid=?", old.id);
      this.kick(old.id);
      return reply({ user: { id: old.id, email }, backup: await this.backup(old.id) }, 200, await this.session(old.id));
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
    const { peer, vc } = ws.deserializeAttachment() || {};
    if (!peer) return;
    if (typeof msg !== "string") return this.voice(ws, peer, vc, msg);
    if (msg.length > MAX_MSG) return;
    const now = Date.now(), r = (ws.rate ||= { t: now, n: 0 });
    if (now - r.t > 1000) { r.t = now; r.n = 0; }
    if (++r.n > 50) return;
    let state; try { state = JSON.parse(msg); } catch { return; }
    if (!state || typeof state !== "object" || Array.isArray(state)) return;
    // Choosing a voice channel: a squad room, or one side of a match. An empty name leaves.
    if (typeof state.vc === "string") return ws.serializeAttachment({ peer, vc: state.vc.slice(0, 40) });
    const text = JSON.stringify({ from: peer, state });
    this.last.set(peer, text);
    this.tell(text, ws);
  }
  /* a small sound packet goes to everyone else in the same voice channel, and is not kept */
  voice(ws, peer, vc, msg) {
    if (!vc || !(msg.byteLength >= 8 && msg.byteLength <= 700)) return;
    const now = Date.now(), r = (ws.vrate ||= { t: now, n: 0 });
    if (now - r.t > 1000) { r.t = now; r.n = 0; }
    if (++r.n > 40) return;
    const out = new Uint8Array(6 + msg.byteLength);
    for (let i = 0; i < 6; i++) out[i] = parseInt(peer.slice(i * 2, i * 2 + 2), 16);
    out.set(new Uint8Array(msg), 6);
    let n = 0;
    for (const w of this.ctx.getWebSockets()) if (w !== ws && w.deserializeAttachment()?.vc === vc && ++n <= 7) try { w.send(out); } catch {}
  }
  gone(ws) {
    const { peer } = ws.deserializeAttachment() || {};
    if (peer && this.last.delete(peer) | 1) this.tell(JSON.stringify({ gone: peer }), ws);
  }
  webSocketClose(ws, code) { this.gone(ws); try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {} }
  webSocketError(ws) { this.gone(ws); }
}
