// DemoPilot command line.
//   demopilot run <fixture-dir> [--run-id <id>] [--stop-after <step>[:<scene>]] [--export <dir>]
//   demopilot auto <project-dir> [--run-id <id>] [--stop-after <step>[:<scene>]] [--export <dir>] [--duration <s>]
//   demopilot serve [--port 4317]
//   demopilot preflight
//   demopilot verify <run-id>...
import { parseArgs } from "node:util";
import { runPipeline, StopRequested } from "./pipeline/run.js";
import { runAuto } from "./pipeline/auto.js";
import { preflight } from "./tools/preflight/index.js";
import { sceneSpread, verifyRun } from "./tools/measure/verifyRuns.js";
import { serve } from "./server/index.js";

const USAGE = `Usage:
  demopilot run <fixture-dir> [--run-id <id>] [--stop-after <step>[:<scene>]] [--export <dir>]
  demopilot auto <project-dir> [--run-id <id>] [--stop-after <step>[:<scene>]] [--export <dir>] [--duration <s>]
  demopilot serve [--port <port>]
  demopilot preflight
  demopilot verify <run-id>...`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "preflight") {
    const r = await preflight();
    for (const i of r.items) console.log(`${i.pass ? "ok  " : "FAIL"} ${i.name}${i.detail ? ` (${i.detail})` : ""}${i.pass ? "" : `\n     fix: ${i.fix}`}`);
    process.exit(r.pass ? 0 : 1);
  }
  if (cmd === "serve") {
    const { values } = parseArgs({ args: rest, options: { port: { type: "string" } } });
    serve(values.port ? Number(values.port) : 4317);
    return;
  }
  if (cmd === "verify") {
    if (rest.length === 0) throw new Error(USAGE);
    const runs = [];
    for (const id of rest) runs.push(await verifyRun(id));
    const spread = runs.length > 1 ? sceneSpread(runs) : null;
    console.log(JSON.stringify({ runs, sceneSpread: spread }, null, 2));
    const syncOk = runs.every((r) => r.maxAbsDeltaFrames !== null && r.maxAbsDeltaFrames <= 2);
    const spreadOk = !spread || Object.values(spread).every((v) => v < 0.1);
    console.log(`click sync within 2 frames: ${syncOk ? "PASS" : "FAIL"}; scene length spread < 10%: ${spread ? (spreadOk ? "PASS" : "FAIL") : "n/a"}`);
    process.exit(syncOk && spreadOk ? 0 : 1);
  }
  if (cmd === "auto") {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        "run-id": { type: "string" },
        "stop-after": { type: "string" },
        export: { type: "string" },
        duration: { type: "string" },
      },
    });
    if (positionals.length !== 1) throw new Error(USAGE);
    try {
      const r = await runAuto({
        projectDir: positionals[0],
        runId: values["run-id"],
        stopAfter: values["stop-after"],
        exportDir: values.export,
        targetDurationS: values.duration ? Number(values.duration) : undefined,
      });
      console.log(`\nDone: ${r.finalPath}`);
    } catch (e) {
      if (e instanceof StopRequested) {
        console.log(`\n${e.message} (re-run with the same --run-id to continue)`);
        process.exit(3);
      }
      throw e;
    }
    return;
  }
  if (cmd === "run") {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        "run-id": { type: "string" },
        "stop-after": { type: "string" },
        export: { type: "string" },
      },
    });
    if (positionals.length !== 1) throw new Error(USAGE);
    try {
      const r = await runPipeline({
        fixtureDir: positionals[0],
        runId: values["run-id"],
        stopAfter: values["stop-after"],
        exportDir: values.export,
      });
      console.log(`\nDone: ${r.finalPath}`);
    } catch (e) {
      if (e instanceof StopRequested) {
        console.log(`\n${e.message} (re-run with the same --run-id to continue)`);
        process.exit(3);
      }
      throw e;
    }
    return;
  }
  console.error(USAGE);
  process.exit(2);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
