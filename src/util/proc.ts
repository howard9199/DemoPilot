// Small helpers around child processes (ffmpeg / ffprobe).
import { spawn } from "node:child_process";

export type ProcResult = { code: number; stdout: string; stderr: string };

export function run(cmd: string, args: string[], opts: { cwd?: string; input?: Buffer } = {}): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => err.push(d));
    p.on("error", reject);
    p.on("close", (code) =>
      resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }),
    );
    if (opts.input) p.stdin.end(opts.input);
    else p.stdin.end();
  });
}

export async function runOk(cmd: string, args: string[], opts: { cwd?: string } = {}): Promise<string> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.code}):\n${r.stderr.slice(-2000)}`);
  return r.stdout;
}

// Media duration in milliseconds, read from the container/stream metadata.
export async function probeDurationMs(file: string): Promise<number> {
  const out = await runOk("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const s = parseFloat(out.trim());
  if (!Number.isFinite(s)) throw new Error(`cannot read duration of ${file}`);
  return Math.round(s * 1000);
}

export async function probeVideo(file: string): Promise<{ width: number; height: number; fps: number; durationMs: number }> {
  const out = await runOk("ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", file,
  ]);
  const j = JSON.parse(out);
  const st = j.streams[0];
  const [n, d] = String(st.r_frame_rate).split("/").map(Number);
  return { width: st.width, height: st.height, fps: n / (d || 1), durationMs: Math.round(parseFloat(j.format.duration) * 1000) };
}
