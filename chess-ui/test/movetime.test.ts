import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultConfig,
  formatMoveTime,
  moveTimeOptions,
  moveTimeRange,
  roundMoveTime,
} from "../src/game/types.ts";

const units = { seconds: "sec", minutes: "min", unlimited: "Unlimited" };

test("move-time presets span coarse human-friendly values up to ten minutes plus unlimited", () => {
  assert.deepEqual(moveTimeOptions, [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600]);
  assert.equal(moveTimeRange.min, 0.01);
  assert.equal(moveTimeRange.max, 600);
  assert.equal(moveTimeRange.default, 1);
  assert.equal(moveTimeRange.unlimited, 0);
  assert.equal(defaultConfig.plyTime, moveTimeRange.default);
  assert.ok(moveTimeOptions.includes(defaultConfig.plyTime));
});

test("move-time presets are strictly increasing and labels use seconds or minutes", () => {
  let previous = 0;
  for (const seconds of moveTimeOptions) {
    assert.ok(seconds > previous, `${seconds} should exceed ${previous}`);
    previous = seconds;
  }
  assert.equal(formatMoveTime(0.1, units), "0.1 sec");
  assert.equal(formatMoveTime(0.25, units), "0.25 sec");
  assert.equal(formatMoveTime(1, units), "1 sec");
  assert.equal(formatMoveTime(30, units), "30 sec");
  assert.equal(formatMoveTime(60, units), "1 min");
  assert.equal(formatMoveTime(120, units), "2 min");
  assert.equal(formatMoveTime(600, units), "10 min");
  assert.equal(formatMoveTime(moveTimeRange.unlimited, units), "Unlimited");
});

test("calibrated move times retain centisecond precision and never become unlimited", () => {
  assert.equal(roundMoveTime(0.373), 0.37);
  assert.equal(roundMoveTime(1.256), 1.26);
  assert.equal(roundMoveTime(0.001), moveTimeRange.min);
  assert.equal(formatMoveTime(0.37, units), "0.37 sec");
});
