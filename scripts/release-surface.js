import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// This is a diagnostic, not a security guarantee. Never inspect browser state,
// send telemetry, or manufacture results in the running application.
export function inspectBundle(text) {
  return {
    bytes: Buffer.byteLength(text),
    hexIdentifierMatches: (text.match(/\b_0x[0-9a-f]+\b/gi) ?? []).length,
    sourceMapReferences: (text.match(/(?:\/\/[#@]|\/\*[#@])\s*sourceMappingURL\s*=/g) ?? []).length,
    toolNameReferences: (text.match(/javascript-obfuscator/gi) ?? []).length
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = ["opening-app.bundle.js", "engine.worker.bundle.js", "remote-engine-ui.bundle.js"];
  for (const path of paths) {
    const result = inspectBundle(await readFile(new URL("../" + path, import.meta.url), "utf8"));
    console.log(path, JSON.stringify(result));
    if (result.sourceMapReferences) process.exitCode = 1;
  }
  console.log("Static fingerprints can change; public browser code and a public repository remain readable.");
}
