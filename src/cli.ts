#!/usr/bin/env node
import * as fs from "fs";
import * as path from "path";
import { collectEvidence } from "./collector";
import { lintPlanManifest, parsePlanMarkdown } from "./parser";
import { evaluateAndBuildReport, renderMarkdownReport } from "./reporter";

function getArg(args: string[], flag: string, defaultVal?: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return defaultVal;
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0] || "check";

  const planFile = getArg(args, "--plan", "TASK.md")!;
  const absPlan = path.resolve(process.cwd(), planFile);

  if (!fs.existsSync(absPlan)) {
    console.error(`[liar-atlas] Plan file not found: ${absPlan}`);
    process.exit(2);
  }

  const manifest = parsePlanMarkdown(absPlan);

  if (command === "lint") {
    const warnings = lintPlanManifest(manifest);
    if (warnings.length === 0) {
      console.log(`[liar-atlas] Plan lint passed (${manifest.tasks.length} tasks).`);
      process.exit(0);
    }
    warnings.forEach((w) => console.warn(w));
    process.exit(warnings.some((w) => w.startsWith("[ERROR]")) ? 1 : 0);
  }

  if (command === "check") {
    const baseRef = getArg(args, "--base", "main")!;
    const headRef = getArg(args, "--head", "HEAD")!;
    const outJson = getArg(args, "--out-json", "gap-report.json")!;
    const outMd = getArg(args, "--out-md", "gap-report.md")!;

    const evidence = collectEvidence(process.cwd(), manifest, baseRef, headRef);
    const report = evaluateAndBuildReport(manifest, evidence, baseRef, headRef);
    const md = renderMarkdownReport(report);

    fs.mkdirSync(path.dirname(path.resolve(outJson)), { recursive: true });
    fs.writeFileSync(outJson, JSON.stringify(report, null, 2), "utf-8");
    fs.mkdirSync(path.dirname(path.resolve(outMd)), { recursive: true });
    fs.writeFileSync(outMd, md, "utf-8");

    console.log(`[liar-atlas] Gate: ${report.summary.gate_status} | Actual: ${Math.round(report.summary.actual_completion_rate * 100)}% | Report: ${outJson}`);
    process.exit(report.summary.gate_status === "PASS" ? 0 : 1);
  }

  console.error(`Unknown command: ${command}. Use 'check' or 'lint'.`);
  process.exit(2);
}

main();
