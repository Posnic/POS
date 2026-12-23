"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {
  shadowLanguage,
  LANGUAGES,
} = require("../api/src/utils/shadow-language");

test("handoff languages match the shipped UI catalogue", () => {
  const packs = fs
    .readdirSync(path.join(__dirname, "../languages"))
    .filter((file) => /^[a-z]{2}(?:-[A-Z]{2})?\.json$/.test(file))
    .map((file) => file.replace(".json", ""));
  assert.deepEqual([...LANGUAGES].sort(), ["en", ...packs].sort());
});

test("only supported owner preferences are accepted", () => {
  for (const code of LANGUAGES) {
    assert.equal(shadowLanguage({ language: code }, "owner"), code);
    assert.equal(shadowLanguage({ language: code }, "support"), "");
  }
  assert.equal(shadowLanguage({ language: "zh-tw" }, "owner"), "zh-TW");
  assert.equal(shadowLanguage({ language: "no" }, "owner"), "nb");
  for (const language of [
    undefined,
    null,
    [],
    {},
    "unknown",
    "../ta",
    "</script>",
    "ta-IN",
  ]) {
    assert.equal(shadowLanguage({ language }, "owner"), "");
  }
});

const controller = fs.readFileSync(
  path.join(__dirname, "../api/src/controllers/shadow-login.controller.js"),
  "utf8",
);
const script = controller.match(/<script>\s*([\s\S]*?)<\/script>/i)[1];

function runPage(language, blocked = false) {
  const stored = new Map([
    ["language_code", "fr"],
    ["language_herf", "fr_dashboard.html"],
  ]);
  let redirect;
  const payload = JSON.stringify({ token: "test-token", language, next: "" });
  vm.runInNewContext(script.replace("${payload}", payload), {
    localStorage: {
      setItem(key, value) {
        if (blocked) throw new Error("storage blocked");
        stored.set(key, value);
      },
    },
    document: {},
    location: {
      replace(value) {
        redirect = value;
      },
    },
  });
  return { stored, redirect };
}

test("rendered sign-in script stores both existing UI preference keys before redirect", () => {
  assert.match(controller, /language: shadowLanguage\(claims, shadowActor\)/);
  for (const language of LANGUAGES) {
    const { stored, redirect } = runPage(shadowLanguage({ language }, "owner"));
    assert.equal(stored.get("language_code"), language);
    assert.equal(
      stored.get("language_herf"),
      language === "en" ? "dashboard.html" : language + "_dashboard.html",
    );
    assert.equal(redirect, "/dashboard.html");
  }
});

test("old links and support access retain the current preference; denied storage does not block login", () => {
  for (const claims of [{}, { language: "unsupported" }]) {
    assert.equal(
      runPage(shadowLanguage(claims, "owner")).stored.get("language_code"),
      "fr",
    );
  }
  assert.equal(
    runPage(shadowLanguage({ language: "ta" }, "support")).stored.get(
      "language_code",
    ),
    "fr",
  );
  assert.equal(runPage("ta", true).redirect, "/dashboard.html");
});
