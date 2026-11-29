import test from "node:test";
import assert from "node:assert/strict";
import { inspectBundle } from "../scripts/release-surface.js";

test("release inspection counts common identifiers and source map links", () => {
  const result = inspectBundle("const _0x12a = 1; // javascript-obfuscator\n//# sourceMappingURL=demo.js.map");
  assert.equal(result.hexIdentifierMatches, 1);
  assert.equal(result.toolNameReferences, 1);
  assert.equal(result.sourceMapReferences, 1);
  assert.equal(inspectBundle("const ready = true;").sourceMapReferences, 0);
});
