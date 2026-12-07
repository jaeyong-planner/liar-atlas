import { execSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { performance } from "perf_hooks";
import { collectEvidence } from "../src/collector";
import { scanFileFindings } from "../src/detector";
import { parsePlanMarkdown } from "../src/parser";
import { evaluateAndBuildReport, renderMarkdownReport } from "../src/reporter";
import { EvidenceRecord, PlanManifest } from "../src/types";

interface ScaleSpec {
  id: string;
  label: string;
  changedFiles: number;
  tasks: number;
  linesPerFile: number;
  iterations: number;
}

interface TimingStats {
  mean_ms: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
}

interface ScaleResult {
  id: string;
  label: string;
  changed_files: number;
  tasks: number;
  lines_per_file: number;
  total_lines: number;
  iterations: number;
  parse: TimingStats;
  collect: TimingStats;
  evaluate: TimingStats;
  render: TimingStats;
  total: TimingStats;
  collect_share_pct: number;
  evaluate_share_pct: number;
  files_per_sec: number;
  rss_mb: number;
  heap_used_mb: number;
}

const SCALE_MATRIX: ScaleSpec[] = [
  { id: "S", label: "Small PR", changedFiles: 10, tasks: 5, linesPerFile: 100, iterations: 3 },
  { id: "M", label: "Medium PR", changedFiles: 50, tasks: 20, linesPerFile: 300, iterations: 3 },
  { id: "L", label: "Large PR", changedFiles: 150, tasks: 50, linesPerFile: 400, iterations: 3 },
  { id: "XL", label: "Monorepo Refactor PR", changedFiles: 300, tasks: 100, linesPerFile: 300, iterations: 2 },
];

function runGit(cmd: string, cwd: string): string {
  return execSync(`git ${cmd}`, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "LiarAtlas Perf",
      GIT_AUTHOR_EMAIL: "perf@liar-atlas.local",
      GIT_COMMITTER_NAME: "LiarAtlas Perf",
      GIT_COMMITTER_EMAIL: "perf@liar-atlas.local",
    },
  });
}

function summarize(samples: number[]): TimingStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const max = sorted[sorted.length - 1];
  return {
    mean_ms: Number(mean.toFixed(2)),
    p50_ms: Number(p50.toFixed(2)),
    p95_ms: Number(p95.toFixed(2)),
    max_ms: Number(max.toFixed(2)),
  };
}

function generateTsFile(index: number, lineCount: number, injectIssue: boolean): string {
  const lines: string[] = [
    `// Module ${index}`,
    `export async function handleTask${index}(orderId: string, amount: number): Promise<number> {`,
    `  let total = amount;`,
  ];
  const bodyLines = Math.max(1, lineCount - 6);
  for (let i = 0; i < bodyLines; i++) {
    if (injectIssue && i === Math.floor(bodyLines / 2)) {
      lines.push(`  // TODO: validate downstream settlement checksum for module ${index}`);
    } else {
      lines.push(`  total += ((orderId.length + ${i}) % 7) - 3;`);
    }
  }
  lines.push(`  return total;`, `}`, ``);
  return lines.join("\n");
}

function generatePlan(tasks: number, changedFiles: number): string {
  const lines: string[] = [
    "<!-- liar-atlas-schema: v1.0 -->",
    "# Perf Benchmark Plan",
    "",
    "### [G-01] Performance Benchmark Goal",
    "",
  ];
  for (let t = 0; t < tasks; t++) {
    const taskId = `T-${String(t + 1).padStart(3, "0")}`;
    const fileIdx = t % changedFiles;
    const filePath = `src/mod_${String(fileIdx).padStart(4, "0")}.ts`;
    lines.push(
      `### - [x] [${taskId}] Implement Module ${fileIdx}`,
      `- **@goal**: \`G-01\``,
      `- **@artifacts**:`,
      `  - \`${filePath}\``,
      `- **@symbols**:`,
      `  - \`${filePath}#handleTask${fileIdx}\``,
      `- **Acceptance Criteria**:`,
      `  - [AC-${String(t + 1).padStart(3, "0")}-1] **file_exists**: \`${filePath}\` exists`,
      `  - [AC-${String(t + 1).padStart(3, "0")}-2] **ast_symbol**: \`${filePath}#handleTask${fileIdx}\` implemented`,
      ""
    );
  }
  return lines.join("\n");
}

function setupSyntheticRepo(spec: ScaleSpec): { tmpDir: string; planPath: string } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `liar-atlas-perf-${spec.id}-`));
  runGit("init -b main", tmpDir);
  runGit('config user.name "LiarAtlas Perf"', tmpDir);
  runGit('config user.email "perf@liar-atlas.local"', tmpDir);

  fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "README.md"), "# Perf Repo\n", "utf-8");
  for (let i = 0; i < spec.changedFiles; i++) {
    const filePath = path.join(tmpDir, "src", `mod_${String(i).padStart(4, "0")}.ts`);
    fs.writeFileSync(filePath, `export const placeholder_${i} = ${i};\n`, "utf-8");
  }
  runGit("add -A", tmpDir);
  runGit('commit -m "base"', tmpDir);

  runGit("checkout -b pr", tmpDir);
  for (let i = 0; i < spec.changedFiles; i++) {
    const filePath = path.join(tmpDir, "src", `mod_${String(i).padStart(4, "0")}.ts`);
    fs.writeFileSync(filePath, generateTsFile(i, spec.linesPerFile, i % 10 === 0), "utf-8");
  }
  const planPath = path.join(tmpDir, "TASK.md");
  fs.writeFileSync(planPath, generatePlan(spec.tasks, spec.changedFiles), "utf-8");
  runGit("add -A", tmpDir);
  runGit('commit -m "pr changes"', tmpDir);

  return { tmpDir, planPath };
}

function runScaleBenchmark(spec: ScaleSpec): {
  result: ScaleResult;
  collectorBreakdown?: {
    changed_files: number;
    name_only_ms: number;
    single_unified_diff_ms: number;
    per_file_n_diffs_ms: number;
    fs_read_all_ms: number;
    speedup_potential_x: number;
  };
} {
  const { tmpDir, planPath } = setupSyntheticRepo(spec);
  try {
    const parseSamples: number[] = [];
    const collectSamples: number[] = [];
    const evalSamples: number[] = [];
    const renderSamples: number[] = [];
    const totalSamples: number[] = [];

    for (let iter = 0; iter < spec.iterations; iter++) {
      const t0 = performance.now();
      const manifest = parsePlanMarkdown(planPath);
      const t1 = performance.now();
      const evidence = collectEvidence(tmpDir, manifest, "main", "HEAD");
      const t2 = performance.now();
      const report = evaluateAndBuildReport(manifest, evidence, "main", "HEAD");
      const t3 = performance.now();
      renderMarkdownReport(report);
      const t4 = performance.now();

      parseSamples.push(t1 - t0);
      collectSamples.push(t2 - t1);
      evalSamples.push(t3 - t2);
      renderSamples.push(t4 - t3);
      totalSamples.push(t4 - t0);
    }

    const mem = process.memoryUsage();
    const parse = summarize(parseSamples);
    const collect = summarize(collectSamples);
    const evaluate = summarize(evalSamples);
    const render = summarize(renderSamples);
    const total = summarize(totalSamples);

    const result: ScaleResult = {
      id: spec.id,
      label: spec.label,
      changed_files: spec.changedFiles,
      tasks: spec.tasks,
      lines_per_file: spec.linesPerFile,
      total_lines: spec.changedFiles * spec.linesPerFile,
      iterations: spec.iterations,
      parse,
      collect,
      evaluate,
      render,
      total,
      collect_share_pct: Number(((collect.mean_ms / total.mean_ms) * 100).toFixed(1)),
      evaluate_share_pct: Number(((evaluate.mean_ms / total.mean_ms) * 100).toFixed(1)),
      files_per_sec: Number(((spec.changedFiles / total.mean_ms) * 1000).toFixed(1)),
      rss_mb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heap_used_mb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
    };

    // On Large PR (L), also run Collector Subprocess Breakdown micro-benchmark
    let collectorBreakdown;
    if (spec.id === "L") {
      const n0 = performance.now();
      const rawNames = runGit("diff --name-only main..HEAD", tmpDir).trim();
      const n1 = performance.now();
      const files = rawNames.split(/\r?\n/).filter(Boolean);

      const u0 = performance.now();
      runGit("diff -U5 main..HEAD", tmpDir);
      const u1 = performance.now();

      const f0 = performance.now();
      for (const f of files) {
        fs.readFileSync(path.join(tmpDir, f), "utf-8");
      }
      const f1 = performance.now();

      const p0 = performance.now();
      for (const f of files) {
        runGit(`diff -U5 main..HEAD -- "${f}"`, tmpDir);
      }
      const p1 = performance.now();

      const singleMs = u1 - u0;
      const perFileMs = p1 - p0;
      collectorBreakdown = {
        changed_files: files.length,
        name_only_ms: Number((n1 - n0).toFixed(2)),
        single_unified_diff_ms: Number(singleMs.toFixed(2)),
        per_file_n_diffs_ms: Number(perFileMs.toFixed(2)),
        fs_read_all_ms: Number((f1 - f0).toFixed(2)),
        speedup_potential_x: Number((perFileMs / Math.max(0.01, singleMs)).toFixed(1)),
      };
    }

    return { result, collectorBreakdown };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runSharedFileRescanMicro() {
  const uniqueFiles = 5;
  const tasksCount = 100;
  const linesPerFile = 2000;

  const fileContents = new Map<string, string>();
  const existingFiles = new Set<string>();
  const fileNames: string[] = [];

  for (let i = 0; i < uniqueFiles; i++) {
    const name = `src/core_${i}.ts`;
    fileNames.push(name);
    existingFiles.add(name);
    fileContents.set(name, generateTsFile(i, linesPerFile, false));
  }

  const manifest: PlanManifest = {
    manifest_version: "1.0.0",
    generated_at: new Date().toISOString(),
    source_file: "TASK.md",
    plan_hash: "sha256:benchmark",
    goals: [],
    roadmap: [],
    workflow_stages: [],
    tasks: Array.from({ length: tasksCount }, (_, t) => ({
      task_id: `T-${String(t + 1).padStart(3, "0")}`,
      title: `Shared Core Task ${t + 1}`,
      declared_done_in_doc: true,
      external_dependencies: [],
      expected_artifacts: fileNames,
      expected_symbols: [`src/core_${t % uniqueFiles}.ts#handleTask${t % uniqueFiles}`],
      expected_tests: [],
      acceptance_criteria: fileNames.map((f, idx) => ({
        criterion_id: `T-${t + 1}-FS-${idx + 1}`,
        type: "file_exists" as const,
        target: f,
        description: `Exists: ${f}`,
        required: true,
      })),
    })),
  };

  const evidence: EvidenceRecord = {
    changed_files: fileNames,
    existing_files: existingFiles,
    file_contents: fileContents,
    diff_by_file: new Map(),
    findings: [],
  };

  // Warmup
  evaluateAndBuildReport(manifest, evidence, "main", "HEAD");

  const evalSamples: number[] = [];
  const cachedScanSamples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    evaluateAndBuildReport(manifest, evidence, "main", "HEAD");
    const t1 = performance.now();
    evalSamples.push(t1 - t0);

    const c0 = performance.now();
    for (const [f, content] of fileContents.entries()) {
      scanFileFindings(f, content);
    }
    const c1 = performance.now();
    cachedScanSamples.push(c1 - c0);
  }

  const currentStats = summarize(evalSamples);
  const uniqueScanStats = summarize(cachedScanSamples);

  return {
    scenario: `${tasksCount} tasks sharing ${uniqueFiles} core files (${linesPerFile} lines each)`,
    current_total_file_scans: tasksCount * uniqueFiles,
    unique_files: uniqueFiles,
    current_evaluate_ms: currentStats,
    unique_scan_once_ms: uniqueScanStats,
    redundant_work_ratio_x: Number(
      (currentStats.mean_ms / Math.max(0.01, uniqueScanStats.mean_ms)).toFixed(1)
    ),
  };
}

function runRegexStressMicro() {
  // 1. 50,000-line package-lock.json style file
  const lockLines: string[] = ["{"];
  for (let i = 0; i < 50_000; i++) {
    lockLines.push(`  "node_modules/pkg-${i}": { "version": "1.0.${i % 10}", "resolved": "https://registry.npmjs.org/pkg-${i}/-/pkg-${i}-1.0.0.tgz" },`);
  }
  lockLines.push("}");
  const lockContent = lockLines.join("\n");

  // 2. Minified single-line bundles with regex-challenging tokens (quotes + throw new Error + catch + process.env)
  const makeMinifiedLine = (targetBytes: number): string => {
    const chunk =
      'throw new Error("partial message without keyword ' +
      "a".repeat(200) +
      '");try{const x=process.env.NODE_ENV||"prod";}catch(e){log(e);}';
    const repeat = Math.max(1, Math.ceil(targetBytes / chunk.length));
    return chunk.repeat(repeat).slice(0, targetBytes);
  };

  const cases = [
    { name: "lockfile-50k-lines", file: "package-lock.json", content: lockContent },
    { name: "minified-50kb-1line", file: "dist/bundle-50k.min.js", content: makeMinifiedLine(50_000) },
    { name: "minified-200kb-1line", file: "dist/bundle-200k.min.js", content: makeMinifiedLine(200_000) },
    { name: "minified-500kb-1line", file: "dist/bundle-500k.min.js", content: makeMinifiedLine(500_000) },
  ];

  return cases.map((c) => {
    // Warmup
    scanFileFindings(c.file, c.content);
    const samples: number[] = [];
    let findingsCount = 0;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const findings = scanFileFindings(c.file, c.content);
      const t1 = performance.now();
      findingsCount = findings.length;
      samples.push(t1 - t0);
    }
    const stats = summarize(samples);
    const sizeKb = Number((Buffer.byteLength(c.content, "utf-8") / 1024).toFixed(1));
    return {
      name: c.name,
      file: c.file,
      size_kb: sizeKb,
      lines: c.content.split(/\r?\n/).length,
      findings: findingsCount,
      scan_ms: stats,
      mb_per_sec: Number(((sizeKb / 1024 / (stats.mean_ms / 1000))).toFixed(2)),
    };
  });
}

function main(): void {
  console.log("=== LiarAtlas Runtime & Scalability Benchmark ===");
  console.log(`Platform: ${process.platform} (${os.cpus()[0]?.model ?? "unknown CPU"}) | Node ${process.version}\n`);

  const scaleResults: ScaleResult[] = [];
  let collectorBreakdown: ReturnType<typeof runScaleBenchmark>["collectorBreakdown"];

  for (const spec of SCALE_MATRIX) {
    process.stdout.write(`Running scale [${spec.id}] ${spec.label} (${spec.changedFiles} files, ${spec.tasks} tasks)... `);
    const { result, collectorBreakdown: cb } = runScaleBenchmark(spec);
    scaleResults.push(result);
    if (cb) collectorBreakdown = cb;
    console.log(
      `done -> total mean ${result.total.mean_ms}ms (collect ${result.collect.mean_ms}ms [${result.collect_share_pct}%], eval ${result.evaluate.mean_ms}ms)`
    );
  }

  process.stdout.write("Running micro-benchmark: shared-file rescan overhead... ");
  const sharedFileMicro = runSharedFileRescanMicro();
  console.log(
    `done -> evaluate ${sharedFileMicro.current_evaluate_ms.mean_ms}ms vs unique-scan ${sharedFileMicro.unique_scan_once_ms.mean_ms}ms (${sharedFileMicro.redundant_work_ratio_x}x)`
  );

  process.stdout.write("Running micro-benchmark: large/minified file regex stress... ");
  const regexStress = runRegexStressMicro();
  console.log("done\n");

  const report = {
    generated_at: new Date().toISOString(),
    environment: {
      platform: process.platform,
      arch: process.arch,
      node_version: process.version,
      cpu: os.cpus()[0]?.model ?? "unknown",
      cpu_cores: os.cpus().length,
    },
    scale_matrix: scaleResults,
    collector_subprocess_breakdown: collectorBreakdown,
    shared_file_rescan_micro: sharedFileMicro,
    regex_stress_micro: regexStress,
  };

  const outDir = path.resolve(process.cwd(), "eval-reports");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "perf-report.json"), JSON.stringify(report, null, 2), "utf-8");

  const mdLines: string[] = [
    "# LiarAtlas Runtime & Scalability Benchmark Report (Baseline)",
    "",
    `- **Generated At**: ${report.generated_at}`,
    `- **Environment**: ${report.environment.platform}/${report.environment.arch}, Node ${report.environment.node_version}, ${report.environment.cpu} (${report.environment.cpu_cores} cores)`,
    "",
    "## 1. End-to-End Pipeline Scaling Matrix",
    "",
    "| Scale | Files | Tasks | Total Lines | Parse (ms) | Collect (ms) | Evaluate (ms) | Render (ms) | **Total Mean (ms)** | Collect Share | Throughput (files/s) | RSS (MB) |",
    "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...scaleResults.map(
      (r) =>
        `| \`${r.id}\` (${r.label}) | ${r.changed_files} | ${r.tasks} | ${r.total_lines.toLocaleString()} | ${r.parse.mean_ms} | ${r.collect.mean_ms} | ${r.evaluate.mean_ms} | ${r.render.mean_ms} | **${r.total.mean_ms}** | ${r.collect_share_pct}% | ${r.files_per_sec} | ${r.rss_mb} |`
    ),
    "",
    "## 2. Collector Subprocess Bottleneck Breakdown (Scale L)",
    "",
    ...(collectorBreakdown
      ? [
          `- **Changed Files**: ${collectorBreakdown.changed_files}`,
          `- \`git diff --name-only\`: **${collectorBreakdown.name_only_ms} ms**`,
          `- \`fs.readFileSync\` (all ${collectorBreakdown.changed_files} files): **${collectorBreakdown.fs_read_all_ms} ms**`,
          `- Single unified \`git diff -U5 main..HEAD\`: **${collectorBreakdown.single_unified_diff_ms} ms**`,
          `- Current N× per-file \`git diff -U5 -- <file>\`: **${collectorBreakdown.per_file_n_diffs_ms} ms** (**${collectorBreakdown.speedup_potential_x}× slower** than single unified diff)`,
        ]
      : ["- N/A"]),
    "",
    "## 3. Shared-File Rescanning Overhead (`reporter.ts`)",
    "",
    `- **Scenario**: ${sharedFileMicro.scenario}`,
    `- **Current (\`evaluateAndBuildReport\`, ${sharedFileMicro.current_total_file_scans} file scans)**: mean **${sharedFileMicro.current_evaluate_ms.mean_ms} ms** (p95: ${sharedFileMicro.current_evaluate_ms.p95_ms} ms)`,
    `- **Unique-file scan once (${sharedFileMicro.unique_files} scans)**: mean **${sharedFileMicro.unique_scan_once_ms.mean_ms} ms**`,
    `- **Redundant Work Ratio**: **${sharedFileMicro.redundant_work_ratio_x}×**`,
    "",
    "## 4. Large File & Minified Single-Line Regex Stress (`detector.ts`)",
    "",
    "| Case | Size (KB) | Lines | Findings | Mean (ms) | p95 (ms) | Throughput (MB/s) |",
    "| :--- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...regexStress.map(
      (r) =>
        `| \`${r.name}\` | ${r.size_kb} | ${r.lines.toLocaleString()} | ${r.findings} | ${r.scan_ms.mean_ms} | ${r.scan_ms.p95_ms} | ${r.mb_per_sec} |`
    ),
  ];

  fs.writeFileSync(path.join(outDir, "perf-report.md"), mdLines.join("\n") + "\n", "utf-8");

  // Console Summary Table
  console.log("Scale Matrix Summary:");
  for (const r of scaleResults) {
    console.log(
      `  [${r.id}] ${String(r.changed_files).padStart(3)} files | total=${String(r.total.mean_ms).padStart(8)}ms | collect=${String(r.collect.mean_ms).padStart(8)}ms (${r.collect_share_pct}%) | eval=${String(r.evaluate.mean_ms).padStart(6)}ms | ${r.files_per_sec} files/s`
    );
  }
  if (collectorBreakdown) {
    console.log(
      `\nCollector Breakdown (${collectorBreakdown.changed_files} files): single git diff=${collectorBreakdown.single_unified_diff_ms}ms vs N× per-file git diff=${collectorBreakdown.per_file_n_diffs_ms}ms (${collectorBreakdown.speedup_potential_x}x slower) | fs.readFileSync=${collectorBreakdown.fs_read_all_ms}ms`
    );
  }
  console.log("\nRegex Stress Summary:");
  for (const r of regexStress) {
    console.log(
      `  [${r.name.padEnd(20)}] ${String(r.size_kb).padStart(7)} KB | mean=${String(r.scan_ms.mean_ms).padStart(7)}ms | ${r.mb_per_sec} MB/s | findings=${r.findings}`
    );
  }
  console.log(`\nReports written to:\n  - eval-reports/perf-report.json\n  - eval-reports/perf-report.md`);
}

main();
