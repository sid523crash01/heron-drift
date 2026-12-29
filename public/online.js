/* Sign-in screen and live connection for the hosted game. The game itself asks for its
   connection, player and save through window.claude.use(name); this file answers those calls. */
(() => {
  const $ = (id) => document.getElementById(id);
  const api = async (path, body) => {
    const r = await fetch("/api/" + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || "Something went wrong. Try again."), { status: r.status, sent: j.sent });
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
  const T = { email: ["Sign in", "Email me a code", "Enter your email and we will send you a 6-digit code. New here? The same code makes your account."], code: ["Check your email", "Confirm", ""],
    register: ["Create your pilot", "Create account", "Your robot and progress are saved to this account."], login: ["Welcome back", "Sign in", "Pick up where you left off."] };
  let mode = "email", mail = true, wait = 0, tick = 0;
  const again = () => { const s = Math.ceil((wait - Date.now()) / 1000), b = $("aAgain"); b.disabled = s > 0; b.textContent = s > 0 ? "New code in " + s : "Send a new code"; if (s <= 0) { clearInterval(tick); tick = 0; } };
  const sent = () => { wait = Date.now() + 45000; clearInterval(tick); tick = setInterval(again, 500); again(); };
  const show = (m, msg = "") => { mode = m; const [h, b, p] = T[m], pw = m === "register" || m === "login"; $("ah").textContent = h; $("ab").textContent = b; $("aerr").textContent = msg;
    $("ap").textContent = m === "code" ? "We sent a 6-digit code to " + $("aMail").value.trim() + ". It works for 15 minutes. If you cannot see it, look in spam." : p;
    $("fMail").hidden = m === "code"; $("fPass").hidden = !pw; $("fCode").hidden = $("aAgain").hidden = $("aBack").hidden = m !== "code"; $("aPass").autocomplete = m === "login" ? "current-password" : "new-password";
    $("aSwap").textContent = m === "register" ? "I have an account" : "Create an account"; $("aSwap").hidden = !pw; $("aNote").hidden = m === "code" || m === "login";
    $("aNote").firstElementChild.textContent = mail ? "We store your email and your game progress. " : "We store your email, your password in scrambled form, and your game progress. ";
    if (m === "code") { $("aCode").value = ""; $("aCode").focus(); } };
  const done = (u, save) => { user = u; stored = save || null; clearInterval(tick); $("auth").hidden = true; $("who").textContent = u.email; enter(); $("go")?.focus(); };
  const say = (x) => (x instanceof TypeError ? "No connection. Check your internet and try again." : x.message);
  $("aSwap").onclick = () => show(mode === "register" ? "login" : "register");
  $("aBack").onclick = () => { show("email"); $("aMail").focus(); };
  const ask = async () => { try { await api("code", { email: $("aMail").value }); show("code"); sent(); } catch (x) { if (!x.sent) throw x; show("code", x.message); if (!tick) sent(); } };
  $("aAgain").onclick = async () => { $("aAgain").disabled = true; $("aerr").textContent = ""; try { await ask(); } catch (x) { $("aerr").textContent = say(x); again(); } };
  $("aCode").oninput = () => { const c = $("aCode"), v = c.value.replace(/\D/g, "").slice(0, 6); if (v !== c.value) c.value = v; if (v.length === 6 && !$("ab").disabled) $("aform").requestSubmit(); };
  $("aform").onsubmit = async (e) => { e.preventDefault(); if ($("ab").disabled) return; $("ab").disabled = true; $("aerr").textContent = "";
    try {
      if (mode === "email") await ask();
      else { await api(mode === "code" ? "verify" : mode, { email: $("aMail").value, pass: $("aPass").value, code: $("aCode").value });
        const me = await api("me"); if (!me.user) throw new Error("Your browser blocked the sign-in cookie. Allow cookies for this site and try again."); $("aPass").value = $("aCode").value = ""; done(me.user, me.save); } }
    catch (x) { $("aerr").textContent = say(x); if (mode === "code") $("aCode").select(); if (x.status === 410) location.reload(); }
    $("ab").disabled = false; };
  $("out").onclick = async () => { await new Promise((r) => setTimeout(r, 0)); await api("logout", {}).catch(() => {}); location.reload(); };
  /* deleting asks for proof too: a code by email, or the password while mail is not connected */
  $("del").onclick = async () => { const b = $("delbox"); b.hidden = !b.hidden; if (b.hidden) return; $("delL").firstChild.textContent = mail ? "6-digit code" : "Password"; $("delPass").type = mail ? "text" : "password"; $("delPass").inputMode = mail ? "numeric" : "text"; $("delPass").autocomplete = mail ? "one-time-code" : "current-password"; $("delPass").value = ""; $("delerr").textContent = mail ? "Sending a code to your email." : ""; $("delPass").focus();
    if (mail) try { await api("delete", {}); $("delerr").textContent = "We sent a code to your email. Enter it to delete your account."; } catch (x) { $("delerr").textContent = say(x); } };
  $("delYes").onclick = async () => { const v = $("delPass").value.trim(); if (!v) { $("delerr").textContent = mail ? "Enter the code from your email." : "Enter your password."; return; } try { await api("delete", mail ? { code: v } : { pass: v }); try { localStorage.removeItem("heron-drift-1"); } catch {} location.reload(); } catch (x) { $("delerr").textContent = say(x); } };
  show("email");
  api("me").then((r) => { mail = r.mail !== false; if (r.user) done(r.user, r.save); else { show(mail ? "email" : "register"); $("auth").classList.remove("load"); } }).catch(() => { $("auth").classList.remove("load"); $("aerr").textContent = "No connection. Check your internet and try again."; });
})();
