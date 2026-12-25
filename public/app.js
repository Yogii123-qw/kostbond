const form = document.getElementById("escrowForm");
const output = document.getElementById("output");
const emptyState = document.getElementById("emptyState");
const errorBox = document.getElementById("formError");
const copyButton = document.getElementById("copyButton");
const themeToggle = document.getElementById("themeToggle");
const outputStatus = document.getElementById("outputStatus");
const syncThemePressed = () => {
  const current = document.documentElement.getAttribute("data-theme");
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  themeToggle.setAttribute("aria-pressed", String((current ?? (prefersDark ? "dark" : "light")) === "dark"));
};
syncThemePressed();

themeToggle.addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme");
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const effective = current ?? (prefersDark ? "dark" : "light");
  document.documentElement.setAttribute(
    "data-theme",
    effective === "dark" ? "light" : "dark",
  );
  syncThemePressed();
});

let lastXdr = "";

copyButton.addEventListener("click", async () => {
  if (!lastXdr) return;
  try {
    await navigator.clipboard.writeText(lastXdr);
    copyButton.textContent = "Copied";
    outputStatus.textContent = "Unsigned XDR copied.";
  } catch {
    output.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(output);
    selection?.removeAllRanges();
    selection?.addRange(range);
    outputStatus.textContent = "Clipboard blocked. Prepared transaction selected, copy it manually.";
  }
  window.setTimeout(() => {
    copyButton.textContent = "Copy XDR";
  }, 1600);
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitter = event.submitter;
  const kind = submitter?.dataset.kind ?? "setup";
  const data = Object.fromEntries(new FormData(form).entries());
  errorBox.hidden = true;
  form.setAttribute("aria-busy", "true");
  outputStatus.textContent = "Preparing unsigned transaction.";
  const buttons = form.querySelectorAll("button[type=submit]");
  const submitterLabel = submitter?.textContent;
  if (submitter) submitter.textContent = "Preparing...";
  buttons.forEach((button) => {
    button.disabled = true;
  });
  try {
    const response = await fetch("/api/prepare", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...data, kind }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error ?? "Preparation failed");
    output.textContent = JSON.stringify(payload, null, 2);
    output.hidden = false;
    emptyState.hidden = true;
    lastXdr = payload.xdr ?? payload.setup?.xdr ?? "";
    copyButton.disabled = !lastXdr;
    outputStatus.textContent = "Unsigned transaction prepared. Zero signatures.";
  } catch (error) {
    errorBox.textContent = error instanceof Error ? error.message : "Preparation failed";
    errorBox.hidden = false;
    outputStatus.textContent = "Preparation failed.";
    errorBox.focus();
  } finally {
    form.setAttribute("aria-busy", "false");
    if (submitter && submitterLabel) submitter.textContent = submitterLabel;
    buttons.forEach((button) => {
      button.disabled = false;
    });
  }
});
