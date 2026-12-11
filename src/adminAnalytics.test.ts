import test from "node:test";
import assert from "node:assert/strict";
import { parseAnalyticsDays } from "./admin";

test("accepts supported admin analytics ranges", () => {
  assert.equal(parseAnalyticsDays("7"), 7);
  assert.equal(parseAnalyticsDays("30"), 30);
  assert.equal(parseAnalyticsDays("90"), 90);
});

test("rejects unsupported admin analytics ranges", () => {
  for (const value of ["1", "14", "365", "-7", "7.5", "invalid", "", ["7"]]) {
    assert.equal(parseAnalyticsDays(value), null);
  }
});
