#!/usr/bin/env node
import * as fs from "fs";
import * as path from "path";
import { collectPlanAudit } from "./collector";
import { LocalSlmJudgeAdapter, LocalSlmProvider } from "./local-slm-judge";
import { lintPlanManifest, parsePlanMarkdown } from "./parser";
import {
  evaluateAndBuildReport,
  evaluateAndBuildReportAsync,
  renderMarkdownReport,
} from "./reporter";

function getArg(args: string[], flag: string, defaultVal?: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return defaultVal;
  const value = args[idx + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || "check";

  const planFile = getArg(args, "--plan", "TASK.md")!;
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
    const baseRef = getArg(args, "--base", "main")!;
    const headRef = getArg(args, "--head", "HEAD")!;
    const outJson = getArg(args, "--out-json", "gap-report.json")!;
    const outMd = getArg(args, "--out-md", "gap-report.md")!;

    // Optional Tier 3 Local SLM Judge (Ollama / OpenAI-compatible local server)
    const slmUrl = getArg(args, "--slm-url", process.env.LIAR_ATLAS_SLM_URL);
    const slmModel = getArg(args, "--slm-model", process.env.LIAR_ATLAS_SLM_MODEL);
    const slmProvider = (getArg(args, "--slm-provider", process.env.LIAR_ATLAS_SLM_PROVIDER) ??
      "ollama") as LocalSlmProvider;

    const { manifest, evidence } = collectPlanAudit(process.cwd(), planFile, baseRef, headRef, {
      approvedPlanRef: getArg(args, "--approved-plan-ref"),
      testResultsFile: getArg(args, "--test-results"),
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

  console.error(`Unknown command: ${command}. Use 'check' or 'lint'.`);
  process.exit(2);
}

main().catch((err) => {
  console.error("[liar-atlas] Fatal error:", err);
  process.exit(2);
});
