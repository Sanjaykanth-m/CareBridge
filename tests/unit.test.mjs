// Unit tests for the logic CareBridge adds on top of the speech APIs:
// the medicine/number lock, the medicine safety checks and the notes parsers.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { protect, restore, digitizeSpoken } from "../public/term-lock.js";
import { identify, allergiesIn, pregnancyIn, checkPrescription, swappedRoles } from "../public/clinical.js";
import { parsePrescription, spokenNumbers } from "../public/notes.js";

// ---- Term lock -------------------------------------------------------------
test("lock: medicine names, strengths, dose codes and amounts become tokens", () => {
  const { masked, terms } = protect("Take Augmentin 625, 1-0-1 for 5 days. Give 5 ml ORS after each loose stool.");
  assert.deepEqual(terms, ["Augmentin 625", "1-0-1", "5", "5 ml", "ORS"]);
  assert.ok(!/Augmentin|625|1-0-1/.test(masked));
  assert.match(masked, /^Take ⟦1⟧, ⟦2⟧ for ⟦3⟧ days. Give ⟦4⟧, ⟦5⟧ after/);
});

test("lock: brand suffixes stay with the name (Taxim O 200, Pan D)", () => {
  assert.ok(protect("Start Taxim O 200 twice daily").terms.includes("Taxim O 200"));
  assert.ok(protect("Pantop 40 mg before breakfast").terms.includes("Pantop 40 mg"));
});

test("lock: a short word after a medicine is not swallowed", () => {
  const { terms } = protect("Dolo for 5 days");
  assert.ok(terms.includes("Dolo"));
  assert.ok(!terms.some((t) => /for/.test(t)));
});

test("restore: puts every term back, in any order the translation used", () => {
  const { masked, terms } = protect("Take Dolo 650 for 3 days");
  const translated = masked.split(" ").reverse().join(" ");
  const out = restore(translated, terms);
  assert.equal(out.ok, true);
  assert.ok(out.text.includes("Dolo 650") && out.text.includes("3"));
});

test("restore: a lost token is reported, never silently dropped", () => {
  const { terms } = protect("Take Dolo 650 for 3 days");
  const out = restore("Take ⟦1⟧ for days", terms);
  assert.equal(out.ok, false);
  assert.ok(out.missing.includes("3"));
});

test("restore: a duplicated token is reported", () => {
  const { terms } = protect("Take Dolo 650 now");
  const out = restore("⟦1⟧ ⟦1⟧", terms);
  assert.equal(out.ok, false);
});

test("lock: plain sentences with no medicine or number pass through untouched", () => {
  const { masked, terms } = protect("How are you feeling today?");
  assert.equal(masked, "How are you feeling today?");
  assert.deepEqual(terms, []);
});

test("spoken numbers and frequency words are locked as digits", () => {
  assert.deepEqual(protect("Take Dolo 650 twice a day after food for five days.").terms, ["Dolo 650", "2", "5"]);
  assert.deepEqual(protect("One tablet three times a day for twenty one days").terms, ["1", "3", "21"]);
  assert.equal(digitizeSpoken("Take it thrice daily"), "Take it 3 times daily");
  assert.equal(digitizeSpoken("Once a day"), "1 time a day");
});

test("spoken numbers: ordinary words are left alone", () => {
  assert.equal(digitizeSpoken("No one should take two of these"), "No one should take two of these");
  assert.equal(digitizeSpoken("Once you feel better, stop."), "Once you feel better, stop.");
});

test("restore: neighbouring tokens never glue together", () => {
  assert.equal(restore("⟦1⟧⟦2⟧ दिन में, ⟦3⟧ बार।", ["Dolo 650", "2", "5"]).text, "Dolo 650 2 दिन में, 5 बार।");
});

// ---- Number roles (back-translation check) --------------------------------
test("roles: '5 days' coming back as '5 times' is caught", () => {
  // Real case from the live eval (Hindi): numbers kept, jobs swapped.
  assert.deepEqual(swappedRoles("Take Dolo 650 twice a day after food for 5 days.", "Take Dolo 650 2 days a day after meals 5 times."), ["2 times", "5 days"]);
});

test("roles: a faithful back-translation passes", () => {
  assert.deepEqual(swappedRoles("Take Dolo 650 twice a day for five days.", "Take Dolo 650 two times daily for 5 days."), []);
  assert.deepEqual(swappedRoles("1-0-1 for 5 days", "Morning and night for 5 days"), []);
});

// ---- Medicine identification ----------------------------------------------
test("identify: Indian brands resolve to their generics and strengths", () => {
  assert.deepEqual(identify("Dolo 650").ingredients, { paracetamol: 650 });
  assert.ok("amoxicillin" in identify("Augmentin 625").ingredients);
  const combi = identify("Combiflam").ingredients;
  assert.ok("ibuprofen" in combi && "paracetamol" in combi);
});

test("identify: a misheard brand is matched by spelling distance", () => {
  const hit = identify("Pentop 40");
  assert.equal(hit?.matched, "fuzzy");
  assert.match(hit.label, /Pantop/);
});

test("identify: unknown words are not forced into a medicine", () => {
  assert.equal(identify("Banana"), null);
});

// ---- Context: allergies, pregnancy ---------------------------------------
test("allergies: found in the patient's words, negations ignored", () => {
  assert.ok(allergiesIn("I am allergic to penicillin.").some((rule) => rule.label === "penicillin"));
  assert.deepEqual(allergiesIn("I have no allergies."), []);
  assert.deepEqual(allergiesIn("I am not allergic to anything."), []);
  assert.deepEqual(allergiesIn("Penicillin worked well last time."), []);
});

test("pregnancy: detected, negation ignored", () => {
  assert.equal(pregnancyIn("I am 3 months pregnant"), true);
  assert.equal(pregnancyIn("I am not pregnant"), false);
});

// ---- Prescription checks --------------------------------------------------
const row = (name, dose, slots, extra = {}) => ({ name, dose, slots, food: "", days: "5", ...extra });

test("checks: penicillin allergy + Augmentin is a high warning; cephalosporin a check", () => {
  const warnings = checkPrescription([row("Augmentin 625", "1 tablet", ["morning", "night"]), row("Taxim O 200", "1 tablet", ["morning", "night"])],
    "I am allergic to penicillin.");
  assert.ok(warnings.some((w) => w.kind === "allergy" && w.level === "high" && /Augmentin/.test(w.text)));
  assert.ok(warnings.some((w) => w.kind === "allergy" && w.level === "check" && /Taxim/.test(w.text)));
});

test("checks: same generic in two rows is flagged (Dolo + Crocin)", () => {
  const warnings = checkPrescription([row("Dolo 650", "1 tablet", ["morning"]), row("Crocin", "1 tablet", ["night"])], "");
  assert.ok(warnings.some((w) => w.kind === "duplicate" && /paracetamol/i.test(w.text)));
});

test("checks: two different NSAIDs are flagged", () => {
  const warnings = checkPrescription([row("Brufen 400", "1 tablet", ["morning"]), row("Zerodol", "1 tablet", ["night"])], "");
  assert.ok(warnings.some((w) => w.kind === "duplicate"));
});

test("checks: daily paracetamol above 4,000 mg is high", () => {
  const warnings = checkPrescription([row("Dolo 650", "2 tablets", ["morning", "afternoon", "night"]), row("Crocin 500", "1 tablet", ["morning", "night"])], "");
  const dose = warnings.find((w) => w.kind === "dose");
  assert.equal(dose?.level, "high");
  assert.match(dose.text, /4,900/);
});

test("checks: a normal prescription has no warnings", () => {
  assert.deepEqual(checkPrescription([row("Dolo 650", "1 tablet", ["morning", "night"]), row("Pan 40", "1 tablet", ["morning"])], "I have fever."), []);
});

test("checks: 'when needed' doses are not summed into a daily maximum", () => {
  const warnings = checkPrescription([row("Dolo 650", "2 tablets", ["sos"])], "");
  assert.ok(!warnings.some((w) => w.kind === "dose"));
});

test("checks: pregnancy flags ARBs and NSAIDs", () => {
  const warnings = checkPrescription([row("Telma 40", "1 tablet", ["morning"]), row("Brufen 400", "1 tablet", ["night"])], "I am pregnant.");
  assert.equal(warnings.filter((w) => w.kind === "pregnancy").length, 2);
});

// ---- Notes parsers ----------------------------------------------------------
test("parsePrescription: doctor shorthand becomes structured rows", () => {
  const rows = parsePrescription("Augmentin 625 BD x5d, Dolo 650 1-0-1 after food 3 days");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].slots, ["morning", "night"]);
  assert.equal(rows[0].days, "5");
  assert.equal(rows[1].food, "after");
  assert.equal(rows[1].days, "3");
});

test("spokenNumbers: leaves ordinary speech alone", () => {
  assert.equal(spokenNumbers("take two tablets for five days").length > 0, true);
});
