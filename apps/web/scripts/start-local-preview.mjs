import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, "start", "--hostname", "127.0.0.1"], {
  stdio: "inherit",
  env: {
    ...process.env,
    GUAD_INSECURE_LOCAL_PREVIEW: "1",
    EMPLOYMENT_AUTH_MODE: "anonymous_workspace"
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

const exitCode = await new Promise((resolve) => {
  child.once("exit", (code) => resolve(code ?? 1));
  child.once("error", () => resolve(1));
});
process.exitCode = exitCode;
