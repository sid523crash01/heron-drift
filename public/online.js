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
    let ws, mine = {}, me = "", dirty = false, listeners = [], wait = 1000, peers = new Map(), list = [], told = false;
    const make = (peer, presence, same) => Object.freeze({ peer, by: null, isMe: same, sameTab: same, kind: "viewer", guest: false, presence: Object.freeze(presence), updatedAt: Date.now() });
    const tell = () => { if (told) return; told = true; setTimeout(() => { told = false; list = [...peers.values()]; for (const f of listeners) f({ peers: list, joined: [], left: [], updated: [] }); }, 8); };
    const push = () => { if (dirty && ws?.readyState === 1 && ws.bufferedAmount < 65536) { dirty = false; ws.send(JSON.stringify(mine)); } };
    setInterval(push, 33);
    const open = () => {
      ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/live");
      ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.you) { peers = new Map(); me = m.you; peers.set(me, make(me, { ...mine }, true)); dirty = true; wait = 1000; }
        else if (m.gone) peers.delete(m.gone); else if (m.from && m.state && typeof m.state === "object") peers.set(m.from, make(m.from, m.state, false));
        tell(); };
      ws.onclose = (e) => { peers = new Map(); if (me) peers.set(me, make(me, { ...mine }, true)); tell(); if (e.code !== 4001) { setTimeout(open, wait); wait = Math.min(wait * 1.7, 15000); } };
    };
    signedIn.then(open);
    return Object.freeze({
      presence: async (patch) => { for (const k in patch) if (patch[k] === null) delete mine[k]; else mine[k] = patch[k]; dirty = true; if (me) peers.set(me, make(me, { ...mine }, true)); },
      onPeers: (f) => { listeners.push(f); tell(); return () => (listeners = listeners.filter((g) => g !== f)); },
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
  const T = { register: ["Create your pilot", "Create account", "Your robot and progress are saved to this account."], login: ["Welcome back", "Sign in", "Pick up where you left off."], code: ["Check your email", "Confirm", "We sent a 6-digit code. It works for 15 minutes."], forgot: ["Reset your password", "Send code", "We will email you a 6-digit code."], reset: ["Choose a new password", "Save password", "Enter the 6-digit code from your email."] };
  let mode = "register";
  const show = (m, msg = "") => { mode = m; const [h, b, p] = T[m]; $("ah").textContent = h; $("ab").textContent = b; $("ap").textContent = p; $("aerr").textContent = msg;
    $("fPass").hidden = m === "code" || m === "forgot"; $("fCode").hidden = m !== "code" && m !== "reset"; $("aPass").autocomplete = m === "login" ? "current-password" : "new-password";
    $("aSwap").textContent = m === "register" ? "I have an account" : "Create an account"; $("aSwap").hidden = m === "code" || m === "reset"; $("aForgot").hidden = m !== "login"; $("aBack").hidden = m === "register" || m === "login"; $("aNote").hidden = m !== "register"; };
  const done = (u, save) => { user = u; stored = save || null; $("auth").hidden = true; $("who").textContent = u.email; enter(); $("go")?.focus(); };
  $("aSwap").onclick = () => show(mode === "register" ? "login" : "register");
  $("aForgot").onclick = () => show("forgot"); $("aBack").onclick = () => show("login");
  $("aform").onsubmit = async (e) => { e.preventDefault(); $("ab").disabled = true; $("aerr").textContent = "";
    const email = $("aMail").value, pass = $("aPass").value, code = $("aCode").value;
    try { const r = await api({ code: "verify" }[mode] || mode, { email, pass, code });
      if (r.need) show(r.need); else { const me = await api("me"); if (!me.user) throw new Error("Your browser blocked the sign-in cookie. Allow cookies for this site and try again."); $("aPass").value = $("aCode").value = ""; done(me.user, me.save); } }
    catch (x) { $("aerr").textContent = x instanceof TypeError ? "No connection. Check your internet and try again." : x.message; }
    $("ab").disabled = false; };
  $("out").onclick = async () => { await new Promise((r) => setTimeout(r, 0)); await api("logout", {}).catch(() => {}); location.reload(); };
  $("del").onclick = () => { $("delbox").hidden = !$("delbox").hidden; $("delPass").focus(); };
  $("delYes").onclick = async () => { try { await api("delete", { pass: $("delPass").value }); try { localStorage.removeItem("heron-drift-1"); } catch {} location.reload(); } catch (x) { $("delerr").textContent = x.message; } };
  show("register");
  api("me").then((r) => { if (r.user) done(r.user, r.save); else { $("auth").classList.remove("load"); } }).catch(() => { $("auth").classList.remove("load"); $("aerr").textContent = "No connection. Check your internet and try again."; });
})();
