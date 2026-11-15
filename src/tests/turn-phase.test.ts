import assert from "node:assert/strict";
import test from "node:test";
import { BackgroundScheduler } from "../background/scheduler.js";
import { TurnPhase, isTurnPhase } from "../background/turn-phase.js";

const job = () => ({ run: async () => ({ kind: "consolidation" as const, workerId: "worker", examined: 0, changed: 0, createdIds: [] }) });
const slice = (scheduler: BackgroundScheduler) => scheduler.runSlice([job()], { enabled: true, maximumOperations: 1, timeBudgetMs: 100 });

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

test("listening holds background cognition and the queue; idle lets both go", async () => {
  const scheduler = new BackgroundScheduler();
  const phase = new TurnPhase(scheduler);
  phase.set("listening");
  assert.equal((await slice(scheduler)).status, "deferred");
  assert.equal(phase.holdsQueue, true);
  phase.set("idle");
  assert.equal(phase.holdsQueue, false);
  assert.equal((await slice(scheduler)).status, "completed");
});

test("speaking holds background cognition but lets queued tasks run", async () => {
  const scheduler = new BackgroundScheduler();
  const phase = new TurnPhase(scheduler);
  const state = phase.set("speaking");
  assert.equal(state.holdsBackground, true);
  assert.equal(state.holdsQueue, false);
  assert.equal((await slice(scheduler)).status, "deferred");
  phase.set("idle");
});

test("refreshing or switching phases holds one lease, released once", async () => {
  const scheduler = new BackgroundScheduler();
  const phase = new TurnPhase(scheduler);
  phase.set("listening");
  phase.set("listening");
  phase.set("speaking");
  phase.set("listening");
  phase.set("idle");
  assert.equal(scheduler.foregroundActive, false);
  phase.set("idle");
  assert.equal(scheduler.foregroundActive, false);
});

test("a phase nobody refreshes lapses, so a closed page can't hold work off", async () => {
  const scheduler = new BackgroundScheduler();
  const time = clock();
  const phase = new TurnPhase(scheduler, { ttlMs: 20_000, now: time.now });
  phase.set("listening");
  time.advance(19_000);
  assert.equal(phase.state().phase, "listening");
  phase.set("listening");   // refreshed
  time.advance(19_000);
  assert.equal(phase.state().phase, "listening");
  time.advance(2_000);
  const state = phase.state();
  assert.equal(state.phase, "idle");
  assert.equal(state.holdsBackground, false);
  assert.equal(scheduler.foregroundActive, false);
});

test("the queue hold has a ceiling, so long dictation can't starve queued tasks", () => {
  const scheduler = new BackgroundScheduler();
  const time = clock();
  const phase = new TurnPhase(scheduler, { ttlMs: 20_000, maxQueueHoldMs: 60_000, now: time.now });
  phase.set("listening");
  for (let elapsed = 0; elapsed < 50_000; elapsed += 10_000) { time.advance(10_000); phase.set("listening"); }
  assert.equal(phase.holdsQueue, true);
  time.advance(10_000);
  phase.set("listening");
  assert.equal(phase.holdsQueue, false, "past the ceiling the queue runs");
  assert.equal(phase.state().holdsBackground, true, "background still waits");
  phase.set("idle");
  phase.set("listening");
  assert.equal(phase.holdsQueue, true, "a new turn holds the queue again");
  phase.set("idle");
});

test("only known phases are accepted", () => {
  assert.equal(isTurnPhase("listening"), true);
  assert.equal(isTurnPhase("thinking"), false);
  assert.equal(isTurnPhase(undefined), false);
});
