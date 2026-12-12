#!/usr/bin/env node
import * as fs from "fs";
import * as path from "path";
import { parseArgs } from "node:util";
import { collectPlanAudit } from "./collector";
import { LocalSlmJudgeAdapter } from "./local-slm-judge";
import { lintPlanManifest, parsePlanMarkdown } from "./parser";
import {
  evaluateAndBuildReport,
  evaluateAndBuildReportAsync,
  renderMarkdownReport,
} from "./reporter";

const usage = [
  "liar-atlas lint [--plan TASK.md]",
  "liar-atlas check [--plan TASK.md] [--base main] [--head HEAD]",
  "  [--approved-plan-ref REF] [--test-results FILE]",
  "  [--out-json FILE] [--out-md FILE]",
  "  [--slm-url URL --slm-model MODEL --slm-provider ollama|openai]",
].join("\n");

function readOptions(command: string, args: string[]) {
  const names = ["plan"];
  if (command === "check") names.push("base", "head", "approved-plan-ref", "test-results",
    "out-json", "out-md", "slm-url", "slm-model", "slm-provider");
  const { tokens } = parseArgs({
    args, strict: true, allowPositionals: false, tokens: true,
    options: Object.fromEntries(names.map(name => [name, { type: "string" as const }])),
  });
  const options = new Map<string, string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (options.has(token.name)) throw new Error(`Duplicate option --${token.name}`);
    if (!token.value?.trim()) throw new Error(`Missing value for --${token.name}`);
    options.set(token.name, token.value);
  }
  return options;
}

// Reports may replace previous reports, but never the plan, test data or one another.
function validatePaths(inputs: string[], outputs: string[]) {
  const seen = new Set<string>();
  for (const [index, file] of [...inputs, ...outputs].entries()) {
    const absolute = path.resolve(file);
    const stats = fs.statSync(absolute, { bigint: true, throwIfNoEntry: false });
    const parent = path.dirname(absolute);
    const resolved = fs.existsSync(parent)
      ? path.join(fs.realpathSync.native(parent), path.basename(absolute)) : absolute;
    const name = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    const keys = [name];
    if (stats?.ino) keys.push(`inode:${stats.dev}:${stats.ino}`);
    if (index >= inputs.length) {
      if (keys.some(key => seen.has(key))) throw new Error("Use distinct input and report paths");
      if (stats && !stats.isFile()) throw new Error("Each report must target a file");
    }
    keys.forEach(key => seen.add(key));
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ?? "check";
  const help = (s: string) => s === "--help" || s === "-h";
  if ((args.length === 1 && help(command)) ||
      (args.length === 2 && ["lint", "check"].includes(command) && help(args[1]))) {
    console.log(usage);
    return;
  }
  if (command !== "lint" && command !== "check") throw new Error("Expected 'check' or 'lint'");
  const options = readOptions(command, args.slice(1));
  const planFile = options.get("plan") ?? "TASK.md";
  const absPlan = path.resolve(process.cwd(), planFile);

  if (command === "lint") {
    const manifest = parsePlanMarkdown(absPlan);
    const warnings = lintPlanManifest(manifest);
    if (warnings.length === 0) {
      console.log(`[liar-atlas] Plan lint passed (${manifest.tasks.length} tasks).`);
      process.exit(0);
    }
    warnings.forEach((w) => console.warn(w));
    process.exit(warnings.some((w) => w.startsWith("[ERROR]")) ? 1 : 0);
  }

  if (command === "check") {
    const baseRef = options.get("base") ?? "main";
    const headRef = options.get("head") ?? "HEAD";
    const outJson = options.get("out-json") ?? "gap-report.json";
    const outMd = options.get("out-md") ?? "gap-report.md";
    const testResultsFile = options.get("test-results");
    validatePaths(testResultsFile ? [absPlan, testResultsFile] : [absPlan], [outJson, outMd]);

    // Optional Tier 3 Local SLM Judge (Ollama / OpenAI-compatible local server)
    const slmUrl = options.get("slm-url") ?? process.env.LIAR_ATLAS_SLM_URL;
    const slmModel = options.get("slm-model") ?? process.env.LIAR_ATLAS_SLM_MODEL;
    const slmProvider = options.get("slm-provider") ?? process.env.LIAR_ATLAS_SLM_PROVIDER ?? "ollama";
    if (slmProvider !== "ollama" && slmProvider !== "openai") {
      throw new Error("--slm-provider must be ollama or openai");
    }
    if ([...options.keys()].some(k => k.startsWith("slm-")) && !(slmUrl && slmModel)) {
      throw new Error("Supply both SLM URL and model using options or environment variables");
    }

    const { manifest, evidence } = collectPlanAudit(process.cwd(), planFile, baseRef, headRef, {
      approvedPlanRef: options.get("approved-plan-ref"),
      testResultsFile,
    });
    const report =
      slmUrl && slmModel
        ? await evaluateAndBuildReportAsync(manifest, evidence, baseRef, headRef, {
            semanticJudge: new LocalSlmJudgeAdapter({
              baseUrl: slmUrl,
              model: slmModel,
              provider: slmProvider,
              apiKey: process.env.LIAR_ATLAS_SLM_API_KEY,
            }),
          })
        : evaluateAndBuildReport(manifest, evidence, baseRef, headRef);

    const md = renderMarkdownReport(report);

    fs.mkdirSync(path.dirname(path.resolve(outJson)), { recursive: true });
    fs.writeFileSync(outJson, JSON.stringify(report, null, 2), "utf-8");
    fs.mkdirSync(path.dirname(path.resolve(outMd)), { recursive: true });
    fs.writeFileSync(outMd, md, "utf-8");

    console.log(
      `[liar-atlas] Gate: ${report.summary.gate_status} | Actual: ${Math.round(report.summary.actual_completion_rate * 100)}% | Score: ${report.summary.avg_rubric_score ?? "-"}/100 | Report: ${outJson}`
    );
    process.exit(report.summary.gate_status === "PASS" ? 0 : 1);
  }
}

main().catch((err) => {
  console.error("[liar-atlas]", err instanceof Error ? err.message : "Verification failed");
  process.exit(2);
});
