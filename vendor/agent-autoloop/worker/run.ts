// A Windows turn outlives its worker. Its supervisor owns the process tree; this child preserves output and the exit code.
import { spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commandLine, POWERSHELL } from "../host/command.ts";

// Record-only: write each actual spawn next to command-N.json. Must not change how the child is started or how exit is published.
function writeSpawn(commandFile: string, layer: Record<string, unknown>) {
  try {
    const dest = commandFile.replace(/command-(\d+)\.json$/i, "spawn-$1.json");
    if (dest === commandFile) return;
    let list: Record<string, unknown>[] = [];
    try {
      const raw = JSON.parse(readFileSync(dest, "utf8"));
      list = Array.isArray(raw) ? raw : [raw];
    } catch {}
    list.push({ ...layer, at: new Date().toISOString() });
    writeFileSync(`${dest}.tmp`, JSON.stringify(list, null, 2), { mode: 0o600 });
    renameSync(`${dest}.tmp`, dest);
  } catch {
    /* Recording must never change the turn. */
  }
}

if (process.argv[2] === "--supervise") {
  // PowerShell cannot run detached; Node can. Its non-detached child is kept in Node's Windows job, so killing this
  // supervisor also closes PowerShell's job and its entire Agent tree.
  const commandFile = process.argv[3];
  const powershellArgs = [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    path.join(import.meta.dirname, "windows.ps1"),
    "-RunFile",
    commandFile,
    "-Marker",
    process.argv[4],
  ];
  const child = spawn(POWERSHELL, powershellArgs, { stdio: "inherit", windowsHide: true });
  writeSpawn(commandFile, {
    role: "run.ts --supervise → powershell",
    file: POWERSHELL,
    args: powershellArgs,
    cwd: process.cwd(),
    pid: child.pid ?? null,
    startedAt: new Date().toISOString(),
    stdin: null,
    envRecorded: false,
  });
  child.on("error", (error) => {
    console.error(error.message);
    process.exit(1);
  });
  child.on("exit", (code) => process.exit(code ?? 1));
} else {
  const commandFile = process.argv[2];
  const { argv, cwd, exit } = JSON.parse(readFileSync(commandFile, "utf8"));
  writeSpawn(commandFile, {
    role: "powershell → node run.ts（本进程）",
    file: process.execPath,
    args: process.argv.slice(1),
    cwd: process.cwd(),
    pid: process.pid,
    startedAt: new Date().toISOString(),
    stdin: null,
    envRecorded: false,
  });
  const publish = (code: number) => {
    writeFileSync(`${exit}.tmp`, String(code), { mode: 0o600 });
    renameSync(`${exit}.tmp`, exit);
  };
  // The command line Windows starts has a limit, and a long prompt passed on it reaches it; spawn may throw that at once.
  const said = (error: NodeJS.ErrnoException) =>
    error.code === "ENAMETOOLONG"
      ? `命令行太长：约 ${argv.join(" ").length} 个字符，Windows 最多 32767。` +
        "把规则里长的说明写进 Skill，提示词里只留一句加载它。"
      : error.message;
  try {
    const [program, args] = commandLine(argv);
    const child = spawn(program, args, { cwd, stdio: "inherit", windowsHide: true });
    writeSpawn(commandFile, {
      role: "commandLine(argv) 后的实际 spawn",
      file: program,
      args,
      cwd,
      pid: child.pid ?? null,
      startedAt: new Date().toISOString(),
      stdin: null,
      envRecorded: false,
      commandLineSource: "autoloop-commandLine",
    });
    child.on("error", (error) => {
      console.error(said(error));
      publish(127);
    });
    child.on("exit", (code) => publish(code ?? 1));
  } catch (error) {
    console.error(said(error as NodeJS.ErrnoException));
    publish(127);
  }
}
