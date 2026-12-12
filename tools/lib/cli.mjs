import fs from "node:fs";
import path from "node:path";

export const EXIT = Object.freeze({
  OK: 0,
  FINDING: 1,
  INVALID: 2,
  EXISTS: 3,
});

export class CliError extends Error {
  constructor(message, exitCode = EXIT.INVALID) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
  }
}

export function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function round(value, decimals = 3) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new CliError(`Expected finite number, received ${String(value)}`);
  }
  const factor = 10 ** decimals;
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function canonicalize(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const sorted = {};
  for (const key of Object.keys(value).sort(compareStrings)) {
    if (value[key] !== undefined) {
      sorted[key] = canonicalize(value[key]);
    }
  }
  return sorted;
}

export function canonicalJson(value) {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function parseCliArgs(argv, spec = {}) {
  const valueFlags = new Set(["format", "output", ...(spec.valueFlags || [])]);
  const multiFlags = new Set([...(spec.multiFlags || [])]);
  const boolFlags = new Set(["help", "force", "strict", ...(spec.boolFlags || [])]);

  const flags = {
    format: "json",
    force: false,
    strict: false,
    help: false,
  };
  for (const name of multiFlags) {
    flags[name] = [];
  }
  const positionals = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      flags.help = true;
      continue;
    }
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith("--")) {
      if (token.startsWith("-") && token.length > 1) {
        throw new CliError(`Unknown option: ${token}`);
      }
      positionals.push(token);
      continue;
    }

    const eqIndex = token.indexOf("=");
    const name = eqIndex === -1 ? token.slice(2) : token.slice(2, eqIndex);
    const inlineValue = eqIndex === -1 ? null : token.slice(eqIndex + 1);

    if (boolFlags.has(name)) {
      if (inlineValue !== null) {
        throw new CliError(`Flag --${name} does not accept a value`);
      }
      flags[name] = true;
      continue;
    }

    if (valueFlags.has(name) || multiFlags.has(name)) {
      let value = inlineValue;
      if (value === null) {
        if (i + 1 >= argv.length) {
          throw new CliError(`Missing value for --${name}`);
        }
        value = argv[++i];
      }
      if (multiFlags.has(name)) {
        flags[name].push(value);
      } else {
        flags[name] = value;
      }
      continue;
    }

    throw new CliError(`Unknown option: --${name}`);
  }

  if (flags.format !== "json" && flags.format !== "markdown") {
    throw new CliError(`Unsupported --format "${flags.format}"; expected "json" or "markdown"`);
  }

  return { flags, positionals };
}

export function readTextFile(filePath, label = "input") {
  if (!filePath || typeof filePath !== "string") {
    throw new CliError(`Missing ${label} file path`);
  }
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw new CliError(`Cannot read ${label} file "${filePath}": ${error.code || error.message}`);
  }
}

export function readJsonFile(filePath, label = "JSON") {
  const text = readTextFile(filePath, label);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new CliError(`Invalid ${label} in "${filePath}": ${error.message}`);
  }
}

export function writeResult(content, { outputPath, force = false } = {}) {
  const text = content.endsWith("\n") ? content : `${content}\n`;
  if (!outputPath) {
    process.stdout.write(text);
    return;
  }
  const resolved = path.resolve(outputPath);
  if (fs.existsSync(resolved) && !force) {
    throw new CliError(
      `Refusing to overwrite existing file "${outputPath}"; pass --force to replace it`,
      EXIT.EXISTS,
    );
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, text, "utf8");
}

export function renderOutput(payload, renderMarkdown, flags) {
  const text = flags.format === "markdown" ? renderMarkdown(payload) : canonicalJson(payload);
  writeResult(text, { outputPath: flags.output, force: flags.force });
}

export function runCli(handler, usageText) {
  try {
    const code = handler();
    process.exitCode = typeof code === "number" ? code : EXIT.OK;
  } catch (error) {
    if (error instanceof CliError) {
      process.stderr.write(`Error: ${error.message}\n`);
      if (error.exitCode === EXIT.INVALID && usageText) {
        process.stderr.write(`\nRun with --help for usage.\n`);
      }
      process.exitCode = error.exitCode;
      return;
    }
    process.stderr.write(`Unexpected error: ${error?.message || String(error)}\n`);
    process.exitCode = EXIT.INVALID;
  }
}
