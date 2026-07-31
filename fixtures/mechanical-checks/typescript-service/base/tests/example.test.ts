import assert from "node:assert/strict";
import { test } from "node:test";

import { value } from "../src/example.ts";

test("exports the fixture value", () => {
  assert.equal(value, 1);
});
