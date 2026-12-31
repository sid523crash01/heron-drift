/* Sign-in screen and live connection for the hosted game. The game itself asks for its
   connection, player and save through window.claude.use(name); this file answers those calls. */
(() => {
  const $ = (id) => document.getElementById(id);
  const api = async (path, body) => {
    const r = await fetch("/api/" + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || "Something went wrong. Try again."), { status: r.status });
    return j;
  };
  let user = null, enter; const signedIn = new Promise((r) => (enter = r));

  /* live connection: newest state wins, about 30 a second at most, and it reconnects by itself */
  const room = (() => {
    let ws, mine = {}, me = "", dirty = false, listeners = [], wait = 1000, peers = new Map(), list = [], told = false, vc = "", ear = null;
    const tune = () => { if (ws?.readyState === 1) ws.send(JSON.stringify({ vc })); };
    const make = (peer, presence, same) => Object.freeze({ peer, by: null, isMe: same, sameTab: same, kind: "viewer", guest: false, presence: Object.freeze(presence), updatedAt: Date.now() });
    const tell = () => { if (told) return; told = true; setTimeout(() => { told = false; list = [...peers.values()]; for (const f of listeners) f({ peers: list, joined: [], left: [], updated: [] }); }, 8); };
    const push = () => { if (dirty && ws?.readyState === 1 && ws.bufferedAmount < 65536) { dirty = false; ws.send(JSON.stringify(mine)); } };
    setInterval(push, 33);
    const open = () => {
      ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/live");
      ws.binaryType = "arraybuffer";
      ws.onmessage = (e) => { let m;
        if (typeof e.data !== "string") { const a = new Uint8Array(e.data); if (a.length > 13) ear?.([...a.subarray(0, 6)].map((x) => x.toString(16).padStart(2, "0")).join(""), a.slice(6)); return; } try { m = JSON.parse(e.data); } catch { return; }
        if (m.you) { peers = new Map(); me = m.you; peers.set(me, make(me, { ...mine }, true)); dirty = true; wait = 1000; if (vc) tune(); }
        else if (m.gone) peers.delete(m.gone); else if (m.from && m.state && typeof m.state === "object") peers.set(m.from, make(m.from, m.state, false));
        tell(); };
      ws.onclose = (e) => { peers = new Map(); if (me) peers.set(me, make(me, { ...mine }, true)); tell(); if (e.code !== 4001) { setTimeout(open, wait); wait = Math.min(wait * 1.7, 15000); } };
    };
    signedIn.then(open);
    return Object.freeze({
      presence: async (patch) => { for (const k in patch) if (patch[k] === null) delete mine[k]; else mine[k] = patch[k]; dirty = true; if (me) peers.set(me, make(me, { ...mine }, true)); },
      onPeers: (f) => { listeners.push(f); tell(); return () => (listeners = listeners.filter((g) => g !== f)); },
      voice: (c) => { vc = c || ""; tune(); }, sendVoice: (u) => { if (vc && ws?.readyState === 1 && ws.bufferedAmount < 24000) ws.send(u); }, onVoice: (f) => (ear = f),
      peers: () => list, connected: () => ws?.readyState === 1,
    });
  })();
  let stored = null;
  const db = { doc: () => ({
    onSnapshot: (f) => { signedIn.then(() => f({ exists: !!stored, data: () => stored, metadata: { fromCache: false } })); return () => {}; },
    set: async (d) => { try { await api("save", d); } catch (e) { throw { code: e.status === 401 ? "not_granted" : "unavailable" }; } },
  }) };
  window.claude = { use: async (n) => { if (!["room", "user", "db"].includes(n)) return null; await signedIn; return n === "room" ? room : n === "db" ? db : { id: async () => user.id }; } };

  /* sign-in screen */
  const T = { register: ["Create your pilot", "Create account", "Your robot and progress are saved to this account."], login: ["Welcome back", "Sign in", "Pick up where you left off."],
    reset: ["New password", "Save password", "Enter your email, your backup code and a new password."], backup: ["Save your backup code", "I saved it", "If you forget your password, this code lets you set a new one. Take a screenshot or copy it somewhere safe."] };
  let mode = "register", next = null;
  const show = (m, msg = "") => { mode = m; const [h, b, p] = T[m], bk = m === "backup"; $("ah").textContent = h; $("ab").textContent = b; $("ap").textContent = p; $("aerr").textContent = msg;
    $("fMail").hidden = $("fPass").hidden = bk; $("aMail").required = !bk; $("fCode").hidden = m !== "reset"; $("aKey").hidden = $("aCopy").hidden = !bk; $("fPass").firstChild.textContent = m === "login" ? "Password" : (m === "reset" ? "New password" : "Password") + ", 8 characters or more"; $("aPass").autocomplete = m === "login" ? "current-password" : "new-password";
    $("aSwap").textContent = m === "register" ? "I have an account" : "Create an account"; $("aSwap").hidden = m === "reset" || bk; $("aForgot").hidden = m !== "login"; $("aBack").hidden = m !== "reset"; $("aNote").hidden = m !== "register"; };
  const showCode = (code, then) => { next = then; $("aKey").textContent = code; $("aCopy").textContent = "Copy code"; show("backup"); $("auth").classList.remove("load"); $("auth").hidden = false; $("ab").focus(); };
  const done = (u, save) => { user = u; stored = save || null; $("auth").hidden = true; $("aKey").textContent = ""; $("who").textContent = u.email; enter(); $("go")?.focus(); };
  const say = (x) => (x instanceof TypeError ? "No connection. Check your internet and try again." : x.message);
  /* everyone gets a backup code: new players at sign-up, older accounts the next time they open the game */
  const arrive = async (me, code) => { const go = () => done(me.user, me.save); if (!code && me.backup === false) code = (await api("backup", {}).catch(() => ({}))).backup; code ? showCode(code, go) : go(); };
  $("aSwap").onclick = () => show(mode === "register" ? "login" : "register");
  $("aForgot").onclick = () => { $("aPass").value = ""; show("reset"); }; $("aBack").onclick = () => show("login");
  $("aCopy").onclick = async () => { try { await navigator.clipboard.writeText($("aKey").textContent); $("aCopy").textContent = "Copied"; } catch { getSelection().selectAllChildren($("aKey")); $("aCopy").textContent = "Press and hold the code to copy"; } };
  $("aform").onsubmit = async (e) => { e.preventDefault(); if (mode === "backup") { const f = next; next = null; f?.(); return; } if ($("ab").disabled) return; $("ab").disabled = true; $("aerr").textContent = "";
    try { const r = await api(mode, { email: $("aMail").value, pass: $("aPass").value, code: $("aCode").value }), me = await api("me");
      if (!me.user) throw new Error("Your browser blocked the sign-in cookie. Allow cookies for this site and try again."); $("aPass").value = $("aCode").value = ""; await arrive(me, r.backup); }
    catch (x) { $("aerr").textContent = say(x); }
    $("ab").disabled = false; };
  $("newkey").onclick = async () => { $("keyerr").textContent = ""; try { const r = await api("backup", {}); showCode(r.backup, () => { $("auth").hidden = true; $("aKey").textContent = ""; }); } catch (x) { $("keyerr").textContent = say(x); } };
  $("out").onclick = async () => { await new Promise((r) => setTimeout(r, 0)); await api("logout", {}).catch(() => {}); location.reload(); };
  $("del").onclick = () => { $("delbox").hidden = !$("delbox").hidden; $("delPass").focus(); };
  $("delYes").onclick = async () => { try { await api("delete", { pass: $("delPass").value }); try { localStorage.removeItem("heron-drift-1"); } catch {} location.reload(); } catch (x) { $("delerr").textContent = say(x); } };
  show("register");
  api("me").then((r) => (r.user ? arrive(r) : $("auth").classList.remove("load"))).catch(() => { $("auth").classList.remove("load"); $("aerr").textContent = "No connection. Check your internet and try again."; });
})();
