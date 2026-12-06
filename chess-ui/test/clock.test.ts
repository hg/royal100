import assert from "node:assert/strict";
import { test } from "node:test";
import { Clock } from "../src/game/clock.ts";
import { formatTime } from "../src/utils/time.ts";

test("clock counts elapsed time once, including fractions between display ticks", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const clock = new Clock(undefined, Date.now);
  const observed: number[] = [];
  const unsubscribe = clock.subscribe(() => observed.push(clock.remainingMs));
  clock.set(2400, 3000);
  clock.continue();
  clock.continue();
  t.mock.timers.tick(500);
  t.mock.timers.tick(100);
  assert.equal(clock.remainingMs, 1800);
  clock.stop();
  t.mock.timers.tick(2000);
  assert.equal(clock.remainingMs, 1800);
  assert.equal(clock.remainingPct, 60);
  assert.deepEqual(observed, [2400, 1900, 1800]);
  unsubscribe();
  clock.add(500);
  assert.equal(clock.remainingMs, 2300);
  assert.equal(clock.totalMs, 3500);
  assert.equal(observed.length, 3);
});

test("countdown can be adjusted while running; expiry clamps to zero and stops notifications", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  let expirations = 0;
  const clock = new Clock(() => expirations++, Date.now);
  clock.set(1000);
  clock.continue();
  t.mock.timers.tick(100);
  clock.add(100);
  assert.equal(clock.remainingSecs, 1);
  clock.set(200, 500);
  t.mock.timers.tick(400);
  assert.equal(clock.isActive, false);
  assert.equal(clock.remainingMs, 0);
  assert.equal(clock.totalMs, 500);
  t.mock.timers.tick(3000);
  assert.equal(expirations, 1);
  clock.set(0);
  assert.equal(clock.remainingPct, 0);
  clock.continue();
  assert.equal(expirations, 2);
});

test("time formatting carries rounded seconds into minutes and hours", () => {
  assert.equal(formatTime(0), "00:00");
  assert.equal(formatTime(1500), "00:02");
  assert.equal(formatTime(59_600), "01:00");
  assert.equal(formatTime(3_599_500), "01:00:00");
  assert.equal(formatTime(90_061_000), "25:01:01");
});
