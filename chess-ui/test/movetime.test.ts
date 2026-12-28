import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultConfig,
  moveTimeOptions,
  moveTimeRange,
  moveTimeSliderSteps,
  moveTimeToSlider,
  sliderToMoveTime,
} from "../src/game/types.ts";

test("move-time slider visits human-friendly stops across the range and clamps out-of-range values", () => {
  const { min, max, default: fallback } = moveTimeRange;
  assert.equal(min, 0.05);
  assert.equal(max, 20);
  assert.equal(defaultConfig.plyTime, fallback);
  assert.equal(moveTimeToSlider(min), 0);
  assert.equal(moveTimeToSlider(max), moveTimeSliderSteps);
  assert.equal(moveTimeToSlider(min / 2), 0);
  assert.equal(moveTimeToSlider(max * 10), moveTimeSliderSteps);
  assert.equal(sliderToMoveTime(0), min);
  assert.equal(sliderToMoveTime(moveTimeSliderSteps), max);
  const defaultIndex = moveTimeToSlider(fallback);
  assert.equal(sliderToMoveTime(defaultIndex), fallback);
});

test("move-time slider stops are strictly increasing centisecond values and round-trip", () => {
  let previous = 0;
  for (let position = 0; position <= moveTimeSliderSteps; position++) {
    const seconds = sliderToMoveTime(position);
    assert.equal(seconds, Number(seconds.toFixed(2)));
    assert.ok(seconds > previous, `${seconds} should exceed ${previous}`);
    assert.equal(moveTimeToSlider(seconds), position);
    previous = seconds;
  }
  assert.equal(sliderToMoveTime(-1), moveTimeOptions[0]);
  assert.equal(sliderToMoveTime(moveTimeSliderSteps + 1), moveTimeOptions.at(-1));
});

test("custom saved move times snap to the nearest slider stop", () => {
  const position = moveTimeToSlider(0.125);
  assert.equal(position, moveTimeToSlider(0.15));
  assert.equal(sliderToMoveTime(position), 0.15);
  assert.equal(sliderToMoveTime(moveTimeToSlider(0.35)), 0.4);
  assert.equal(sliderToMoveTime(moveTimeToSlider(0.7)), 0.75);
});
