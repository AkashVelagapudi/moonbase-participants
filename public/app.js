"use strict";

const ui = Object.fromEntries(
  ["problems", "sample-input", "sample-expected", "input-help", "cases", "add", "hint", "hint-text",
   "language", "code", "lines", "status", "run", "submit", "diagnostic", "run-code",
   "problem-title", "reference-status", "code-results"]
    .map(id => [id, document.getElementById(id)])
);
const drafts = new Map();
const caseSets = new Map();
let config;
let problem;
let language;
let busy = false;
let locked = false;

const fullscreenGate = document.getElementById("fullscreen-gate");
const fullscreenButton = document.getElementById("enter-fullscreen");
const fullscreenError = document.getElementById("fullscreen-error");
const workspace = document.getElementById("contest-workspace");

function codingAvailable() {
  return document.fullscreenElement === document.documentElement && !document.hidden && document.hasFocus();
}

function syncFullscreen() {
  const available = codingAvailable();
  const wasPaused = workspace.inert;
  workspace.inert = !available && !locked;
  fullscreenGate.hidden = available || locked;

  if (available) {
    setText(fullscreenError);
    if (wasPaused && problem && !locked && !busy) ui.code.focus();
  } else if (!wasPaused && !locked && !document.hidden && document.hasFocus()) {
    fullscreenButton.focus();
  }
  if (problem) updateControls();
}

fullscreenButton.addEventListener("click", async () => {
  if (locked) return;
  if (document.fullscreenElement === document.documentElement) {
    syncFullscreen();
    return;
  }
  if (!document.fullscreenEnabled || !document.documentElement.requestFullscreen) {
    setText(fullscreenError, "Fullscreen is unavailable. Open the participant link directly in a desktop browser.");
    return;
  }
  try {
    await document.documentElement.requestFullscreen();
    syncFullscreen();
  } catch {
    setText(fullscreenError, "The browser did not enter fullscreen. Select Enter fullscreen to try again.");
  }
});
document.addEventListener("fullscreenchange", syncFullscreen);
document.addEventListener("visibilitychange", syncFullscreen);
window.addEventListener("focus", syncFullscreen);
window.addEventListener("blur", syncFullscreen);

function node(tag, value, cssClass) {
  const item = document.createElement(tag);
  if (value !== undefined) item.textContent = value;
  if (cssClass) item.className = cssClass;
  return item;
}

function drawPixelHeadings() {
  const glyphs = {
    "&": [12, 18, 20, 8, 21, 18, 13],
    C: [14, 17, 16, 16, 16, 17, 14],
    D: [30, 17, 17, 17, 17, 17, 30],
    E: [31, 16, 16, 30, 16, 16, 31],
    I: [31, 4, 4, 4, 4, 4, 31],
    N: [17, 25, 25, 21, 19, 19, 17],
    O: [14, 17, 17, 17, 17, 17, 14],
    P: [30, 17, 17, 30, 16, 16, 16],
    R: [30, 17, 17, 30, 20, 18, 17],
    S: [15, 16, 16, 14, 1, 1, 30],
    T: [31, 4, 4, 4, 4, 4, 4],
    U: [17, 17, 17, 17, 17, 17, 14],
  };
  document.querySelectorAll("[data-pixel]").forEach(heading => {
    const label = heading.textContent.trim();
    const letters = Array.from(label.toUpperCase());
    if (letters.some(letter => letter !== " " && !glyphs[letter])) return;
    const canvas = node("canvas");
    const size = 3;
    canvas.width = (letters.length * 6 - 1) * size;
    canvas.height = 7 * size;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.fillStyle = getComputedStyle(heading).color;
    letters.forEach((letter, index) => {
      glyphs[letter]?.forEach((row, y) => {
        for (let x = 0; x < 5; x++) {
          if (row & (16 >> x)) context.fillRect((index * 6 + x) * size, y * size, size, size);
        }
      });
    });
    canvas.setAttribute("aria-hidden", "true");
    heading.replaceChildren(node("span", label, "visually-hidden"), canvas);
  });
}

function field(label, content) {
  const wrapper = node("div", undefined, "field");
  wrapper.append(label, content);
  return wrapper;
}

function setStatus(text, kind = "") {
  ui.status.textContent = text;
  ui.status.className = kind;
}

function draftKey() {
  return problem.id + "/" + language;
}

function updateLineNumbers() {
  const count = ui.code.value.split("\n").length;
  ui.lines.textContent = Array.from({length: count}, (_, index) => index + 1).join("\n");
  ui.lines.scrollTop = ui.code.scrollTop;
}

function saveDraft(value) {
  drafts.set(draftKey(), value);
  try { sessionStorage.setItem(window.moonbaseDraftPrefix + draftKey(), value); } catch {}
}

function loadDraft() {
  let saved = drafts.get(draftKey());
  try { saved ??= sessionStorage.getItem(window.moonbaseDraftPrefix + draftKey()); } catch {}
  ui.code.value = saved ?? "";
  ui.code.scrollTop = 0;
  updateLineNumbers();
}

function cases() {
  return caseSets.get(problem.id);
}

function updateControls() {
  const missing = config.languages.find(item => item.id === language).missing.length > 0;
  const unavailable = busy || locked || !codingAvailable();
  ui.run.disabled = unavailable || cases().length === 0;
  ui["run-code"].disabled = unavailable || missing;
  ui.submit.disabled = unavailable || missing;
  ui.add.disabled = unavailable || cases().length >= config.maxCases;
  ui.language.disabled = unavailable;
  ui.code.readOnly = unavailable;
  ui.cases.querySelectorAll("textarea").forEach(item => { item.readOnly = unavailable; });
  for (const button of ui.problems.children) button.disabled = unavailable || button.dataset.locked === "true";
  ui.cases.querySelectorAll("button").forEach(item => { item.disabled = unavailable; });
}

function setText(item, value = "") {
  item.textContent = value;
  item.hidden = !value;
}

function showOutput(item, result, idle) {
  const hasOutput = Boolean(result?.stdout);
  item.classList.toggle("empty", !hasOutput);
  item.textContent = hasOutput ? result.stdout : idle;
}

function ready() {
  setText(ui.diagnostic);
  ui["code-results"].replaceChildren();
  ui["code-results"].hidden = true;
  if (locked) {
    setStatus("Time is up", "bad");
    return;
  }
  const missing = config.languages.find(item => item.id === language).missing;
  setStatus(missing.length ? config.toolchainHelp : "", missing.length ? "bad" : "");
}

function updateCaseResult(card, result) {
  const input = card.querySelector("textarea");
  const output = card.querySelector(".case-output");
  const status = card.querySelector(".case-status");
  input.setAttribute("aria-invalid", String(Boolean(result?.error)));
  showOutput(output, result, result ? "—" : "Run reference to see expected output");
  setText(status, result?.error);
}

function renderCases() {
  ui.cases.replaceChildren();
  cases().forEach((test, index) => {
    const number = index + 1;
    const card = node("article", undefined, "case");
    const heading = node("div", undefined, "case-head");
    const runCase = node("button", "Run reference", "run-case");
    runCase.type = "button";
    runCase.setAttribute("aria-label", "Run reference for case " + number);
    runCase.addEventListener("click", () => runReferences([index]));
    const remove = node("button", "Remove");
    remove.type = "button";
    remove.setAttribute("aria-label", "Remove case " + number);
    remove.addEventListener("click", () => {
      cases().splice(index, 1);
      renderCases();
      ready();
      setText(ui["reference-status"]);
      const next = ui.cases.querySelectorAll("textarea")[index];
      (next || ui.add).focus();
    });
    const buttons = node("div", undefined, "buttons");
    buttons.append(runCase, remove);
    heading.append(node("h3", "Case " + number), buttons);

    const row = node("div", undefined, "case-grid");
    const input = node("textarea");
    input.id = "input-" + number;
    input.rows = 3;
    input.maxLength = 10000;
    input.spellcheck = false;
    input.placeholder = "e.g. " + problem.placeholder;
    input.value = test.value;
    input.setAttribute("aria-label", "Input for case " + number);
    input.setAttribute("aria-describedby", "input-help case-status-" + number);
    input.addEventListener("input", () => {
      test.value = input.value;
      test.result = null;
      updateCaseResult(card, null);
      setText(ui["reference-status"]);
      ready();
    });
    const label = node("label", "Input", "field-label");
    label.htmlFor = input.id;
    const inputField = field(label, input);

    const output = node("pre", "", "readout case-output");
    const resultField = field(node("span", "Expected output", "field-label"), output);
    const status = node("p", "", "case-status bad");
    status.id = "case-status-" + number;
    status.setAttribute("role", "status");
    resultField.append(status);
    row.append(inputField, resultField);
    card.append(heading, row);
    updateCaseResult(card, test.result);
    ui.cases.append(card);
  });
  updateControls();
}

function selectProblem(selected) {
  problem = selected;
  document.body.dataset.problem = selected.id;
  ui["problem-title"].textContent = selected.id === "A" ? "Prime Range" : "Mirrored Pascal";
  setText(ui["reference-status"]);
  if (!caseSets.has(selected.id)) caseSets.set(selected.id, [{value: "", result: null}]);
  for (const button of ui.problems.children) {
    button.setAttribute("aria-pressed", String(button.dataset.problem === selected.id));
  }
  const [input, output] = selected.sample;
  ui["sample-input"].textContent = input;
  ui["sample-expected"].textContent = output;
  ui["input-help"].textContent = selected.inputHelp;
  ui.hint.open = false;
  ui["hint-text"].textContent = selected.hint;
  loadDraft();
  renderCases();
  ready();
}

async function requestJudge(payload) {
  const response = await fetch("/api/judge", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({...payload, problem: problem.id}),
  });
  if (!response.ok && !response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("Could not reach the judge. Try again.");
  }
  const data = await response.json();
  if (response.status === 410) lockEditor();
  if (!response.ok) throw new Error(data.error || "The judge could not complete the request.");
  return data;
}

async function runReferences(indexes) {
  if (busy || locked || !codingAvailable()) return;
  busy = true;
  updateControls();
  setText(ui["reference-status"], "Running reference…");
  try {
    const data = await requestJudge({
      mode: "reference",
      inputs: indexes.map(index => cases()[index].value),
    });
    const cards = ui.cases.querySelectorAll(".case");
    data.results.forEach((result, position) => {
      const index = indexes[position];
      cases()[index].result = result;
      updateCaseResult(cards[index], result);
    });
    const valid = data.results.filter(result => !result.error).length;
    setText(ui["reference-status"], valid + " of " + indexes.length + " reference outputs ready");
  } catch (error) {
    setText(ui["reference-status"], error.message);
  } finally {
    busy = false;
    updateControls();
  }
}

function showCodeResults(data, labels) {
  const score = data.total === undefined ? "" : " · " + data.passed + "/" + data.total + " passed";
  const good = data.total !== undefined && data.passed === data.total;
  setStatus(data.verdict + score, good ? "good" : "bad");
  setText(ui.diagnostic, [data.stdout, data.stderr].filter(Boolean).join("\n"));
  if (!data.results) return;
  ui["code-results"].hidden = false;
  data.results.forEach((result, index) => {
    const item = node("li", undefined, "test-result");
    const verdict = result.error || result.verdict;
    const label = labels ? labels[index] : index === 0 ? "Sample" : "Hidden " + index;
    const summary = node("span", label + " · " + verdict, result.verdict === "Passed" ? "good" : "bad");
    item.append(summary);
    if (labels && !result.error) {
      const output = node("pre", undefined, "readout");
      showOutput(output, result, "No output");
      item.append(output);
      if (result.stderr) item.append(node("pre", result.stderr, "readout bad"));
    }
    ui["code-results"].append(item);
  });
}

async function runCode(submit) {
  if (busy || locked || !codingAvailable()) return;
  ready();
  if (!ui.code.value.trim()) {
    setStatus("Enter code in the editor first.", "bad");
    ui.code.focus();
    return;
  }
  const custom = cases().map((test, index) => ({...test, number: index + 1}))
    .filter(test => test.value.trim());
  const mode = submit ? "submit" : custom.length ? "run" : "sample";
  const labels = submit ? null : mode === "sample" ? ["Sample"] :
    ["Sample", ...custom.map(test => "Custom case " + test.number)];
  busy = true;
  updateControls();
  setStatus(submit ? "Judging…" : "Running code…");
  try {
    const data = await requestJudge({
      mode, language, code: ui.code.value, inputs: custom.map(test => test.value),
    });
    showCodeResults(data, labels);
    if (data.problemBUnlocked && !config.problems.some(item => item.id === "B")) {
      try {
        config = await window.moonbaseApi("config");
        renderProblems();
      } catch {
        setText(ui.diagnostic, "Problem B is unlocked. Refresh to open it.");
      }
    }
  } catch (error) {
    setStatus(error.message, "bad");
  } finally {
    busy = false;
    updateControls();
  }
}

function lockEditor() {
  locked = true;
  syncFullscreen();
  setStatus("Time is up", "bad");
  document.getElementById("time-up").hidden = false;
}

function renderProblems() {
  ui.problems.replaceChildren();
  for (const item of config.problems) {
    const button = node("button", item.name);
    button.type = "button";
    button.dataset.problem = item.id;
    button.setAttribute("aria-pressed", String(problem?.id === item.id));
    button.addEventListener("click", () => selectProblem(item));
    ui.problems.append(button);
  }
  if (!config.problems.some(item => item.id === "B")) {
    const button = node("button", "Problem B (locked)");
    button.type = "button";
    button.disabled = true;
    button.dataset.locked = "true";
    button.title = "Submit an accepted solution for Problem A to unlock Problem B.";
    ui.problems.append(button);
  }
}

async function start() {
  try {
    await window.startMoonbaseSession(lockEditor);
    config = await window.moonbaseApi("config");
    config.languages.forEach(item => {
      const option = node("option", item.name + (item.missing.length ? " (unavailable)" : ""));
      option.value = item.id;
      ui.language.append(option);
    });
    const available = config.languages.find(item => item.missing.length === 0);
    if (available) ui.language.value = available.id;
    language = ui.language.value;
    renderProblems();
    ui.language.addEventListener("change", () => {
      language = ui.language.value;
      loadDraft();
      updateControls();
      ready();
    });
    ui.code.addEventListener("input", () => {
      saveDraft(ui.code.value);
      updateLineNumbers();
      updateControls();
      ready();
    });
    ui.code.addEventListener("scroll", () => { ui.lines.scrollTop = ui.code.scrollTop; });
    ui.add.addEventListener("click", () => {
      cases().push({value: "", result: null});
      renderCases();
      ready();
      ui.cases.querySelector("article:last-child textarea").focus();
    });
    ui.run.addEventListener("click", () => runReferences(cases().map((_, index) => index)));
    ui["run-code"].addEventListener("click", () => runCode(false));
    ui.submit.addEventListener("click", () => runCode(true));
    selectProblem(config.problems[0]);
    syncFullscreen();
  } catch (error) {
    setStatus(error.message, "bad");
  }
}

drawPixelHeadings();
start();
