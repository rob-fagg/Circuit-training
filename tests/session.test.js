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

test("totals are 19:40, 29:40 and 45:00", () => {
  for (const type of ["legs-core", "upper-core", "mobility"])
    assert.deepEqual([20, 30, 45].map(m => P.clock(build(m, type).total)), ["19:40", "29:40", "45:00"]);
});

test("order: warm-up, two rounds ending in cardio, stretch", () => {
  const { steps } = build(20);
  const moves = steps.filter(s => s.kind === "move").map(s => s.exercise.id);
  const round = ["m1", "m2", "m3", "m4", "m5", "cardio"];
  assert.deepEqual(moves, ["side", "side", "side", ...round, ...round, "stretch", "stretch"]);
  steps.forEach((s, i) => assert.equal(s.start, i ? steps[i - 1].end : 0));
  assert.equal(build(20, "mobility").steps[0].exercise.id, "warm");
});

test("rest follows every main exercise except the last, and nothing else", () => {
  const { steps } = build(30);
  steps.forEach((s, i) => {
    const last = s.round === 2 && s.number === s.of;
    if (s.kind === "move") assert.equal(steps[i + 1]?.kind === "rest", s.part === "Main" && !last);
    else assert.equal(s.seconds, 20);
  });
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

test("versions rotate A, B, C, A and each type is separate", () => {
  const all = ["C", "A", "B"].flatMap(v => [workout("legs-core", v), workout("mobility", v)]);
  const seen = [];
  for (let last, i = 0; i < 4; i++) { last = P.next(all, "legs-core", last).id; seen.push(last); }
  assert.deepEqual(seen, ["legs-core-A", "legs-core-B", "legs-core-C", "legs-core-A"]);
  assert.equal(P.next(all, "mobility", undefined).id, "mobility-A");
  assert.equal(P.next(all, "mobility", "deleted").id, "mobility-A");
  assert.equal(P.next(all, "unknown", undefined), null);
});

test("deleted exercises are reported", () => {
  const r = P.build({ workout: workout("legs-core", "A"), settings, exercises: exercises.filter(e => e.id !== "m3"), minutes: 20 });
  assert.deepEqual(r.missing, ["m3"]);
});

test("position before, during and after", () => {
  const { steps, total } = build(20);
  assert.deepEqual([-1, 0, 29.9, 30, total - 0.1, total].map(t => P.indexAt(steps, t)), [-1, 0, 0, 1, steps.length - 1, steps.length]);
});

test("finds where an exercise is used", () => {
  const all = [workout("legs-core", "A"), { ...workout("mobility", "A"), exercises: [{ id: "x" }] }];
  assert.deepEqual(P.usedIn("m3", all, settings).workouts.map(w => w.id), ["legs-core-A"]);
  assert.equal(P.usedIn("cardio", all, settings).workouts.length, 2);
  assert.deepEqual(["side", "stretch", "m3"].map(id => P.usedIn(id, all, settings).fixed), [true, true, false]);
  assert.deepEqual(P.usedIn("m3", [], undefined), { workouts: [], fixed: false });
});
