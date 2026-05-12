import { spawn } from "child_process";
import { existsSync } from "fs";
import path from "path";

export const SCRIPTS_DIR = path.join(process.cwd(), "scripts");

const VENV_PYTHON_UNIX = path.join(process.cwd(), ".venv", "bin", "python3");
const VENV_PYTHON_WIN = path.join(process.cwd(), ".venv", "Scripts", "python.exe");

export function pythonInterpreter(): string {
  if (process.platform === "win32" && existsSync(VENV_PYTHON_WIN)) return VENV_PYTHON_WIN;
  if (existsSync(VENV_PYTHON_UNIX)) return VENV_PYTHON_UNIX;
  return process.platform === "win32" ? "python" : "python3";
}

/**
 * Run a Python script and return its stdout as a string.
 * Rejects with a descriptive error on non-zero exit.
 */
export function spawnPython(scriptPath: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(pythonInterpreter(), [scriptPath, ...args], { env: { ...process.env } });

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d: Buffer) => { stdout += d.toString(); });
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });

    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Script exited with code ${code}:\n${stderr || stdout}`));
      } else {
        resolve(stdout);
      }
    });

    proc.on("error", (err) => reject(err));
  });
}
