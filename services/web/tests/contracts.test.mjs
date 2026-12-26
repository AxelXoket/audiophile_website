import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import redocly from "@redocly/openapi-core";

// The type generator drops a field that OpenAPI does not know. A flow-style description that YAML cuts at a comma
// therefore loses its text without a word. The structure rule of the generator's own parser names every such field.
const config = await redocly.createConfig({ rules: { struct: "error" } });
const problems = async (source, name) =>
  (await redocly.lintFromString({ source, absoluteRef: `/${name}`, config })).map(found => found.message);

for (const name of ["accounts-api.yaml", "public-api.yaml"]) {
  test(`${name} holds only fields that OpenAPI knows`, async () => {
    const source = readFileSync(new URL(`../../../contracts/${name}`, import.meta.url), "utf8");
    assert.deepEqual(await problems(source, name), []);
    // The rule reads this file: one more field at its root is the one finding.
    assert.deepEqual(await problems(source + "\nstray: true\n", name), ["Property `stray` is not expected here."]);
  });
}

test("A flow-style description without quotes is cut at its comma and reported", async () => {
  const sample = description => ["openapi: 3.1.0", "info: { title: Sample, version: 1.0.0 }", "paths:", "  /sample:", "    get:",
    "      responses:", `        '200': { description: ${description} }`, ""].join("\n");
  assert.deepEqual(await problems(sample('"Stored, then sent."'), "sample.yaml"), []);
  assert.deepEqual(await problems(sample("Stored, then sent."), "sample.yaml"), ["Property `then sent.` is not expected here."]);
});
