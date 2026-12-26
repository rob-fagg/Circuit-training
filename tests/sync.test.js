// Run with: node --test tests/sync.test.js
// Tests the data store in index.html against a simulated Firebase that applies the v2 rules.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const core = html.match(/<script id="sync-core">([\s\S]*?)<\/script>/)[1];
const createStore = new Function(core + "\nreturn createStore;")();

const copy = v => JSON.parse(JSON.stringify(v));
const seeds = { exercises: [{ id: "seed", name: "Starter" }], equipment: [{ id: "eq", label: "Starter kit" }] };
const v2Data = () => ({
  meta: { status: { ready: true, rev: 1 } },
  exercises: {
    a: { id: "a", name: "Squat", gif: "data:video/webm;base64,AAAA", order: 0, rev: 1 },
    b: { id: "b", name: "Row", order: 1, rev: 1 }
  },
  equipment: { kb: { id: "kb", label: "Kettlebell", order: 0, rev: 1 } }
});

function fakeFirebase(data) {
  const fb = { data, writes: [], offline: false, allowed: true, validPassword: "right", refreshOk: true, loseReply: false };
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => copy(body) });
  fb.fetch = async (target, o = {}) => {
    if (fb.offline) throw new TypeError("network");
    const u = new URL(target);
    if (u.host.startsWith("identitytoolkit"))
      return JSON.parse(o.body).password === fb.validPassword
        ? reply(200, { idToken: "t", refreshToken: "r", expiresIn: "3600", email: "me@example.com" })
        : reply(400, { error: { message: "INVALID_LOGIN_CREDENTIALS" } });
    if (u.host.startsWith("securetoken"))
      return fb.refreshOk ? reply(200, { id_token: "t", refresh_token: "r", expires_in: "3600" }) : reply(400, {});
    const keys = decodeURIComponent(u.pathname).slice(1).replace(/\.json$/, "").split("/");
    const denied = reply(401, { error: "Permission denied" });
    if (u.searchParams.get("auth") !== "t" || !fb.allowed) return denied;
    if ((o.method || "GET") === "GET") return reply(200, keys.reduce((v, k) => v?.[k], fb.data) ?? null);
    fb.writes.push(keys.join("/"));
    const [root, list, id] = keys, body = JSON.parse(o.body);
    if (o.method !== "PUT" || root !== "v2" || keys.length !== 3 || body === null) return denied;
    const old = fb.data.v2[list]?.[id];
    if (body.rev !== (old ? old.rev + 1 : 1)) return denied;
    (fb.data.v2[list] ??= {})[id] = body;
    if (fb.loseReply) { fb.loseReply = false; throw new TypeError("network"); }
    return reply(200, body);
  };
  return fb;
}
function device(fb, saved = {}) {
  const m = new Map(Object.entries(saved).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const d = { m, full: false, time: 1e12 };
  d.storage = {
    getItem: k => m.has(k) ? m.get(k) : null,
    setItem: (k, v) => { if (d.full && k !== "ct_auth" && k !== "ct_v2_on") throw new Error("Quota"); m.set(k, String(v)); }
  };
  d.open = () => d.store = createStore({ url: "https://db.test", storage: d.storage, fetch: fb.fetch, seeds, now: () => d.time });
  d.open();
  return d;
}
const login = { apiKey: "k", email: "me@example.com", password: "right" };
async function synced(fb, saved) { const d = device(fb, saved); await d.store.signIn(login); await d.store.pull(); return d; }
const find = (d, id) => d.store.initial("exercises").find(e => e.id === id);

test("loading never writes: new, stale and signed-in devices", async () => {
  const fb = fakeFirebase({ exercises: [{ id: "new" }], v2: v2Data() }), before = copy(fb.data);
  const fresh = device(fb);
  await assert.rejects(fresh.store.pull(), { reason: "signed-out" });
  assert.equal(fresh.m.size, 0);
  const stale = await synced(fb, { ct_exercise_db: [{ id: "old" }] });
  stale.open(); await stale.store.pull();
  assert.deepEqual(fb.writes, []);
  assert.deepEqual(fb.data, before);
});

test("an out-of-date device can't overwrite a newer record, and gets the latest", async () => {
  const fb = fakeFirebase({ v2: v2Data() });
  const one = await synced(fb), two = await synced(fb);
  const staleForm = { ...find(two, "a"), name: "Old edit" };
  assert.equal((await one.store.save("exercises", { ...find(one, "a"), name: "New edit" })).ok, true);
  const r = await two.store.save("exercises", staleForm);
  assert.equal(r.reason, "conflict");
  assert.equal(fb.data.v2.exercises.a.name, "New edit");
  assert.equal(find(two, "a").name, "New edit");
  assert.equal((await two.store.save("exercises", { ...find(two, "a"), name: "Third" })).ok, true);
  assert.equal(fb.data.v2.exercises.a.rev, 3);
});

test("edits to different records from two devices both survive", async () => {
  const fb = fakeFirebase({ v2: v2Data() });
  const one = await synced(fb), two = await synced(fb);
  await one.store.save("exercises", { ...find(one, "a"), name: "A2" });
  await two.store.save("exercises", { ...find(two, "b"), name: "B2" });
  assert.equal(fb.data.v2.exercises.a.name, "A2");
  assert.equal(fb.data.v2.exercises.b.name, "B2");
  assert.equal(fb.data.v2.exercises.a.gif, "data:video/webm;base64,AAAA");
});

test("a deleted record stays deleted, and is kept in Firebase", async () => {
  const fb = fakeFirebase({ v2: v2Data() });
  const one = await synced(fb), two = await synced(fb);
  const stale = find(two, "a");
  await one.store.remove("exercises", find(one, "a"));
  assert.equal(find(one, "a"), undefined);
  assert.equal((await two.store.save("exercises", stale)).reason, "conflict");
  assert.equal(find(two, "a"), undefined);
  assert.equal(fb.data.v2.exercises.a.deleted, true);
  assert.ok(fb.data.v2.exercises.a.gif);
});

test("original browser copies are untouched once shared data is used", async () => {
  const fb = fakeFirebase({ v2: v2Data() });
  const d = await synced(fb, { ct_exercise_db: [{ id: "mine" }], ct_equip_db: [{ id: "kit" }] });
  await d.store.save("exercises", { id: "c", name: "New" });
  assert.equal(d.m.get("ct_exercise_db"), '[{"id":"mine"}]');
  assert.equal(d.m.get("ct_equip_db"), '[{"id":"kit"}]');
  d.open();
  assert.deepEqual(d.store.initial("exercises").map(e => e.id), ["a", "b", "c"]);
});

test("before shared data is ready, edits stay on the device", async () => {
  const fb = fakeFirebase({ v2: null });
  const d = device(fb, { ct_exercise_db: [{ id: "mine", name: "x" }] });
  await d.store.signIn(login);
  assert.deepEqual(await d.store.pull(), { state: "not-ready" });
  assert.equal((await d.store.save("exercises", { id: "mine", name: "y" })).ok, true);
  assert.equal((await d.store.save("exercises", { id: "z", name: "z" })).ok, true);
  await d.store.remove("exercises", { id: "z" });
  d.open();
  assert.deepEqual(d.store.initial("exercises"), [{ id: "mine", name: "y" }]);
  assert.deepEqual(fb.writes, []);
});

test("failed saves say why and change nothing", async () => {
  const fb = fakeFirebase({ v2: v2Data() });
  const d = await synced(fb), rec = { ...find(d, "a"), name: "X" };
  fb.offline = true;
  assert.equal((await d.store.save("exercises", rec)).reason, "offline");
  fb.offline = false; fb.allowed = false;
  assert.equal((await d.store.save("exercises", rec)).reason, "denied");
  fb.allowed = true; d.store.signOut();
  assert.equal((await d.store.save("exercises", rec)).reason, "signed-out");
  assert.equal(find(d, "a").name, "Squat");
  assert.equal(fb.data.v2.exercises.a.name, "Squat");
  const local = device(fb); local.full = true;
  assert.equal((await local.store.save("exercises", { id: "q" })).reason, "full");
});

test("retrying after a lost reply succeeds without a false conflict", async () => {
  const fb = fakeFirebase({ v2: v2Data() });
  const d = await synced(fb), rec = { ...find(d, "a"), name: "X", weight: null };
  fb.loseReply = true;
  assert.equal((await d.store.save("exercises", rec)).reason, "offline");
  assert.equal((await d.store.save("exercises", rec)).ok, true);
  assert.equal(fb.data.v2.exercises.a.rev, 2);
});

test("empty or missing shared data never replaces a good copy", async () => {
  const fb = fakeFirebase({ v2: v2Data() });
  const d = await synced(fb);
  fb.data.v2.exercises = null;
  await assert.rejects(d.store.pull(), { reason: "bad-data" });
  fb.data.v2 = null;
  await assert.rejects(d.store.pull(), { reason: "bad-data" });
  assert.equal(find(d, "a").name, "Squat");
});

test("a full device still shows the latest shared data after a save", async () => {
  const fb = fakeFirebase({ v2: v2Data() });
  const d = await synced(fb);
  fb.data.v2.exercises.b = { id: "b", name: "Row 2", order: 1, rev: 2 };
  d.full = true;
  assert.equal((await d.store.pull()).cached, false);
  const r = await d.store.save("exercises", { ...find(d, "a"), name: "X" });
  assert.deepEqual([r.ok, r.cached, r.items.map(e => e.name)], [true, false, ["X", "Row 2"]]);
});

test("sign-in: wrong password, renewal, expiry", async () => {
  const fb = fakeFirebase({ v2: v2Data() }), d = device(fb);
  await assert.rejects(d.store.signIn({ ...login, password: "wrong" }), { reason: "bad-login" });
  await d.store.signIn(login);
  d.time += 2 * 3600e3;
  assert.equal((await d.store.pull()).state, "synced");
  d.time += 2 * 3600e3; fb.offline = true;
  await assert.rejects(d.store.pull(), { reason: "offline" });
  assert.equal(d.store.status().signedIn, true);
  fb.offline = false; fb.refreshOk = false;
  await assert.rejects(d.store.pull(), { reason: "signed-out" });
  assert.equal(d.store.status().signedIn, false);
});

test("backup holds everything except the sign-in, and changes nothing", async () => {
  const fb = fakeFirebase({ exercises: [{ id: "shared" }], v2: null });
  const d = device(fb, { ct_exercise_db: [{ id: "mine", gif: "data:video/x" }], ct_equip_db: "{broken" });
  assert.deepEqual((await d.store.backup()).firebase, {});
  await d.store.signIn(login);
  const before = [...d.m];
  const b = await d.store.backup();
  assert.deepEqual(b.browser.ct_exercise_db, [{ id: "mine", gif: "data:video/x" }]);
  assert.deepEqual(b.browser.ct_equip_db, { unreadable: "{broken" });
  assert.deepEqual(b.firebase.exercises.data, [{ id: "shared" }]);
  assert.equal(JSON.stringify(b).includes("refreshToken"), false);
  assert.deepEqual([...d.m], before);
  assert.deepEqual(fb.writes, []);
});
