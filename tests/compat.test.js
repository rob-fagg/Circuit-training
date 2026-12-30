// Run with: node --test tests/compat.test.js
// The gym iPad runs iOS 12. Babel converts the main script for it, but the other inline
// scripts run as written, so they can't use ?? or ?. (one use leaves the whole app blank).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

test("scripts that skip Babel avoid syntax iOS 12 can't read", () => {
  const plain = [...html.matchAll(/<script(?![^>]*(?:src=|text\/babel))[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(plain.length >= 4);
  for (const code of plain) assert.doesNotMatch(code.replace(/^\s*\/\/.*$/gm, ""), /\?\?|\?\.(?!\d)|\|\|=|&&=|replaceAll\(|\.at\(/);
});

test("styles avoid inset, which iOS 12 ignores", () => assert.doesNotMatch(html, /\binset:\s*\d/));
