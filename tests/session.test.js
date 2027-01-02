// Run with: node --test tests/session.test.js
// Tests the preset session timeline in index.html using made-up exercises.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const P = new Function(html.match(/<script id="session-core">([\s\S]*?)<\/script>/)[1] + "\nreturn presetSessions;")();

const ids = Array.from({ length: 13 }, (_, i) => `m${i + 1}`);
const exercises = [...ids, "cardio", "warm", "side", "stretch"].map(id =>
  ({ id, name: id, equipment: "Bodyweight", perSide: id === "side" || id === "m2" }));
const times = (id, ...seconds) => seconds.map(s => ({ id, seconds: s }));
const settings = {
  rounds: 2, workSeconds: 60, restSeconds: 20, exercisesByLength: { 20: 5, 30: 8, 45: 13 },
  warmUps: {
    standard: { 20: times("side", 30, 30, 60), 30: times("side", 30, 30, 60), 45: times("side", 30, 30, 30, 30, 60) },
    mobility: { 20: times("warm", 30, 30, 30, 30), 30: times("warm", 30, 30, 30, 30), 45: times("warm", 30, 30, 30, 30, 60) }
  },
  stretches: { 20: times("stretch", 60, 60), 30: times("stretch", 60, 60, 60, 60), 45: times("stretch", 60, 60, 60, 60, 60) }
};
const workout = (sessionType, version) => ({
  id: `${sessionType}-${version}`, sessionType, version, cardio: { id: "cardio" },
  exercises: ids.map(id => ({ id, weight: id === "m1" ? "16kg" : undefined, equipment: id === "m1" ? "Kettlebell" : undefined }))
});
const build = (minutes, type = "legs-core") => P.build({ workout: workout(type, "A"), settings, exercises, minutes });

test("totals are 20:00, 30:00 and 45:20", () => {
  for (const type of ["legs-core", "upper-core", "mobility"])
    assert.deepEqual([20, 30, 45].map(m => P.clock(build(m, type).total)), ["20:00", "30:00", "45:20"]);
});

test("order: warm-up, two rounds ending in cardio, stretch", () => {
  const { steps } = build(20);
  const moves = steps.filter(s => s.kind === "move").map(s => s.exercise.id);
  const round = ["m1", "m2", "m3", "m4", "m5", "cardio"];
  assert.deepEqual(moves, ["side", "side", "side", ...round, ...round, "stretch", "stretch"]);
  steps.forEach((s, i) => assert.equal(s.start, i ? steps[i - 1].end : 0));
  assert.equal(build(20, "mobility").steps[0].exercise.id, "warm");
});

test("breaks: 20s after the warm-up and each main exercise, 10s between stretches", () => {
  const { steps } = build(30);
  steps.forEach((s, i) => {
    const next = steps[i + 1];
    if (s.kind === "rest") { assert.equal(next.kind, "move"); return; }
    const seconds = s.part === "Main" ? 20 : s.number < s.of ? (s.part === "Stretch" ? 10 : 0) : s.part === "Warm-up" ? 20 : 0;
    assert.equal(next?.kind === "rest" ? next.seconds : 0, seconds);
  });
});

test("break time comes out of the stretches, two-sided ones last", () => {
  const ids = new Map([["a", { perSide: true }], ["b", { perSide: false }], ["c", { perSide: true }]]);
  const fit = list => P.fitStretches(list.map(id => ({ id, seconds: 60 })), ids, 20).map(e => e.seconds);
  assert.deepEqual(fit(["a", "c"]), [46, 44]);
  assert.deepEqual(fit(["a", "b", "c"]), [56, 30, 54]);
  assert.deepEqual(fit(["b", "b", "b", "b"]), [48, 48, 47, 47]);
});

test("sides switch exactly halfway, only for per-side moves", () => {
  const { steps } = build(20);
  for (const s of steps) {
    const half = s.start + s.seconds / 2, sided = s.kind === "move" && ["side", "m2"].includes(s.exercise.id);
    assert.equal(P.onSecondSide(s, half - 0.01), false);
    assert.equal(P.onSecondSide(s, half), sided);
  }
});

test("weight and equipment come from the workout entry", () => {
  const e = build(20).steps.find(s => s.exercise?.id === "m1").exercise;
  assert.deepEqual([e.weight, e.equipment], ["16kg", "Kettlebell"]);
});

const parts = ["Back", "Chest", "Shoulders", "Core", "Arms", "Legs", "Full Body"];
const library = [
  ...parts.flatMap(bodyPart => ["strength", "mobility"].flatMap(type => [1, 2, 3, 4, 5].map(n =>
    ({ id: `${bodyPart}-${type}-${n}`, type, bodyPart, equipment: "Bodyweight", weight: "", preset: n < 5 })))),
  ...[1, 2, 3].map(n => ({ id: `cardio-${n}`, type: "cardio", bodyPart: "Core", equipment: "Bodyweight", weight: "", preset: n < 3 }))
];
const byId = new Map(library.map(e => [e.id, e]));
const generate = (sessionType, count, extra) => P.generate({ exercises: library, sessionType, count, ...extra });

test("generated sessions use only ticked, matching exercises, without repeats", () => {
  const allowed = { "upper-core": parts.slice(0, 5), "legs-core": ["Core", "Legs", "Full Body"], mobility: parts };
  for (const type of Object.keys(allowed)) for (const count of [5, 8, 12]) for (let i = 0; i < 50; i++) {
    const w = generate(type, count), list = w.exercises.map(e => byId.get(e.id));
    assert.equal(new Set(list).size, count);
    for (const e of list) assert.ok(e.preset && allowed[type].includes(e.bodyPart) && e.type === (type === "mobility" ? "mobility" : "strength"));
    assert.match(w.cardio.id, /^cardio-[12]$/);
  }
});

test("generated sessions are balanced between body parts", () => {
  const areas = type => generate(type, 5).exercises.map(e => byId.get(e.id).bodyPart);
  assert.deepEqual(areas("upper-core"), ["Back", "Chest", "Shoulders", "Core", "Arms"]);
  assert.equal(areas("legs-core").filter(p => p === "Core").length, 1);
});

test("exercises from last time are avoided while there are others", () => {
  const first = generate("upper-core", 5), avoid = new Set([...first.exercises, first.cardio].map(e => e.id));
  const second = generate("upper-core", 5, { avoid });
  assert.ok([...second.exercises, second.cardio].every(e => !avoid.has(e.id)));
});

test("too few ticked exercises gives a short list, not repeats", () => {
  assert.equal(generate("legs-core", 50).exercises.length, 12);
  assert.equal(P.generate({ exercises: [], sessionType: "mobility", count: 5 }).cardio, null);
});

test("ticks and weights start from the saved workouts, then come from the exercise", () => {
  const saved = [{ rev: 1, exercises: [{ id: "a", weight: "12kg" }, { id: "b", weight: "5kg", equipment: "Dumbbells" }], cardio: { id: "c" } },
    { rev: 3, exercises: [{ id: "a", weight: "20kg" }], cardio: { id: "c" } }];
  const get = ex => { const { preset, weight, equipment } = P.withPresets([{ equipment: "Own", ...ex }], saved)[0]; return [preset, weight, equipment]; };
  assert.deepEqual(get({ id: "a" }), [true, "20kg", "Own"]);
  assert.deepEqual(get({ id: "b" }), [true, "5kg", "Dumbbells"]);
  assert.deepEqual(get({ id: "b", preset: false }), [false, "5kg", "Dumbbells"]);
  assert.deepEqual(get({ id: "b", weight: "" }), [true, "", "Own"]);
  assert.deepEqual(get({ id: "c" }), [true, "", "Own"]);
  assert.deepEqual(get({ id: "z" }), [false, "", "Own"]);
});

test("deleted exercises are reported", () => {
  const r = P.build({ workout: workout("legs-core", "A"), settings, exercises: exercises.filter(e => e.id !== "m3"), minutes: 20 });
  assert.deepEqual(r.missing, ["m3"]);
});

test("position before, during and after", () => {
  const { steps, total } = build(20);
  assert.deepEqual([-1, 0, 29.9, 30, total - 0.1, total].map(t => P.indexAt(steps, t)), [-1, 0, 0, 1, steps.length - 1, steps.length]);
});

test("warm-up and stretch exercises are fixed", () => {
  assert.deepEqual(["side", "stretch", "m3"].map(id => P.isFixed(id, settings)), [true, true, false]);
  assert.equal(P.isFixed("side", undefined), false);
});
