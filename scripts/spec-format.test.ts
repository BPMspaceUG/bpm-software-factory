// Tests für das Spec-Format: Die „Robert sees"-Zeile steht in der Spec-Vorlage und im Issue-Text (#98), die Beschreibung des Pocock-Workflows nennt sie (#99).
// Ausführen: node --test scripts/spec-format.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");

// Nur unformatiert am Zeilenanfang. Die Form selbst definiert SEE-CHECK.md (Skill c-bpm-sk-next-step).
const PAGE_FORM = /^Robert sees: \/\S* \| \S/m;
const NOTHING_FORM = /^Robert sees: nothing$/m;

const TEMPLATE = "local-skills/write-spec/template.md";

test("Spec-Vorlage enthält die Seiten-Form", () => {
  assert.match(read(TEMPLATE), PAGE_FORM);
});

test("Spec-Vorlage enthält die Form „nothing“", () => {
  assert.match(read(TEMPLATE), NOTHING_FORM);
});

test("Spec-Vorlage verweist auf die Definition der Form", () => {
  assert.match(read(TEMPLATE), /SEE-CHECK\.md.*c-bpm-sk-next-step/);
});

test("Issue-Text von /to-factory enthält die Zeile unformatiert am Zeilenanfang", () => {
  const block = read("local-skills/to-factory/SKILL.md").match(/^( *)```\n(\1Spec: [\s\S]*?)^\1```$/m);
  assert.ok(block, "Codeblock mit dem Issue-Text nicht gefunden");
  const body = block[2].split("\n").map((line) => line.replace(block[1], "")).join("\n");
  assert.match(body, /^Robert sees: /m);
});

// Der Pocock-Workflow nennt die Zeile im Fließtext, deshalb hier als Inline-Code statt am Zeilenanfang (#99).
const POCOCK_WORKFLOW = "workflows/pocock/workflow.md";

test("Pocock-Workflow nennt die Zeile pro Seite", () => {
  assert.match(read(POCOCK_WORKFLOW), /`Robert sees: …` pro Seite/);
});

test("Pocock-Workflow nennt die Form „nothing“", () => {
  assert.match(read(POCOCK_WORKFLOW), /`Robert sees: nothing`/);
});

test("Pocock-Workflow verweist auf die Definition der Form", () => {
  assert.match(read(POCOCK_WORKFLOW), /SEE-CHECK\.md.*c-bpm-sk-next-step/);
});
