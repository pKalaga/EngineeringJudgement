const normalize = (value) =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const evaluate = (field) => {
  const answer = ` ${normalize(field.value)} `;
  const groups = JSON.parse(field.dataset.required);
  const matched = groups.filter((group) =>
    group.some((term) => answer.includes(` ${normalize(term)} `)),
  );

  return {
    passed: matched.length === groups.length,
    matched: matched.length,
    total: groups.length,
  };
};

const form = document.querySelector("[data-retrieval-check]");
const result = document.querySelector("[data-result]");
const resultText = document.querySelector("[data-result-text]");
const copyButton = document.querySelector("[data-copy-result]");

form.addEventListener("submit", (event) => {
  event.preventDefault();

  const fields = [...form.querySelectorAll("textarea[data-required]")];
  const checks = fields.map(evaluate);
  const passed = checks.filter((check) => check.passed).length;

  fields.forEach((field, index) => {
    const feedback = document.querySelector(`[data-feedback-for="${field.id}"]`);
    const check = checks[index];
    feedback.dataset.state = check.passed ? "pass" : "review";
    feedback.textContent = check.passed
      ? "All expected keywords were found. Check the relationships with the reference."
      : `Review this answer: ${check.matched} of ${check.total} expected keyword groups were found.`;
    feedback.hidden = false;
  });

  resultText.textContent =
    `Keyword check: ${passed}/${fields.length}. ` +
    (passed === fields.length
      ? "Review the full answers with your teacher before tracing the wire protocol."
      : passed >= 2
        ? "Review the missing terms and their relationships with your teacher."
        : "Review the participant and primitive boundary map with your teacher.");
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "center" });
});

copyButton.addEventListener("click", async () => {
  const responses = [...form.querySelectorAll("textarea[data-required]")]
    .map((field, index) => `${index + 1}. ${field.value.trim() || "(blank)"}`)
    .join("\n");
  const text = `${resultText.textContent}\n\nResponses:\n${responses}`;

  try {
    await navigator.clipboard.writeText(text);
    copyButton.textContent = "Copied";
  } catch {
    const fallback = document.createElement("textarea");
    fallback.value = text;
    fallback.style.position = "fixed";
    fallback.style.opacity = "0";
    document.body.appendChild(fallback);
    fallback.select();
    let copied = false;
    try {
      copied = typeof document.execCommand === "function" &&
        document.execCommand("copy");
    } catch {
      copied = false;
    } finally {
      fallback.remove();
    }
    copyButton.textContent = copied ? "Copied" : "Copy the result and answers manually";
  }
});
