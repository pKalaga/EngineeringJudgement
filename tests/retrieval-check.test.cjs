const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "../learning-box/mcp-servers/assets/retrieval-check.js"),
  "utf8",
);

function page(answer, options = {}) {
  const handlers = {};
  const field = {
    id: "participants",
    value: answer,
    dataset: { required: '[["host"],["client"],["server"]]' },
  };
  const feedback = { dataset: {}, hidden: true };
  const result = { hidden: true, scrollIntoView() {} };
  const resultText = { textContent: "" };
  const copyButton = {
    textContent: "",
    addEventListener(name, handler) { handlers.copy = handler; },
  };
  const form = {
    querySelectorAll() { return [field]; },
    addEventListener(name, handler) { handlers.submit = handler; },
  };
  let appended = 0;
  const document = {
    querySelector(selector) {
      return {
        "[data-retrieval-check]": form,
        "[data-result]": result,
        "[data-result-text]": resultText,
        "[data-copy-result]": copyButton,
        '[data-feedback-for="participants"]': feedback,
      }[selector];
    },
    body: { appendChild() { appended++; } },
    createElement() {
      return { style: {}, select() {}, remove() { appended--; } };
    },
  };
  if ("execCommand" in options) document.execCommand = options.execCommand;
  vm.runInNewContext(source, {
    document, navigator: { clipboard: options.clipboard },
  });
  return {
    feedback, result, resultText, copyButton,
    get appended() { return appended; },
    submit() { handlers.submit({ preventDefault() {} }); },
    copy() { return handlers.copy(); },
  };
}

test("whole words match but substrings do not manufacture a pass", () => {
  const valid = page("The HOST owns the client; the client connects to a server.");
  valid.submit();
  assert.equal(valid.feedback.dataset.state, "pass");
  assert.equal(valid.result.hidden, false);
  assert.match(valid.resultText.textContent, /Keyword check: 1\/1/);
  assert.match(valid.resultText.textContent, /Review the full answers/);

  const invalid = page("hostile clientele serverless");
  invalid.submit();
  assert.equal(invalid.feedback.dataset.state, "review");
  assert.match(invalid.feedback.textContent, /0 of 3/);
});

test("blank and partial answers receive visible review feedback", () => {
  for (const [answer, matches] of [["", 0], ["host and client", 2]]) {
    const current = page(answer);
    current.submit();
    assert.equal(current.feedback.hidden, false);
    assert.equal(current.feedback.dataset.state, "review");
    assert.match(current.feedback.textContent, new RegExp(`${matches} of 3`));
  }
});

test("copy shares the actual responses only after the user action", async () => {
  const copied = [];
  const current = page("host client server", {
    clipboard: { async writeText(text) { copied.push(text); } },
  });
  current.submit();
  assert.equal(copied.length, 0);
  await current.copy();
  assert.equal(copied.length, 1);
  assert.match(copied[0], /Responses:\n1\. host client server/);
  assert.equal(current.copyButton.textContent, "Copied");
});

test("clipboard failures clean up temporary fields and provide a manual route", async () => {
  for (const execCommand of [undefined, () => false, () => { throw new Error("Unsupported"); }]) {
    const options = execCommand === undefined ? {} : { execCommand };
    const current = page("host", options);
    current.submit();
    await current.copy();
    assert.equal(current.appended, 0);
    assert.equal(current.copyButton.textContent, "Copy the result and answers manually");
  }

  const fallback = page("host client server", { execCommand: () => true });
  fallback.submit();
  await fallback.copy();
  assert.equal(fallback.appended, 0);
  assert.equal(fallback.copyButton.textContent, "Copied");
});
