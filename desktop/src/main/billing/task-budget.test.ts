import assert from "node:assert/strict";
import { test } from "node:test";

import { TaskBudgetLedger } from "./task-budget";

test("task budget reserves atomically and blocks a call above the ceiling", () => {
  const ledger = new TaskBudgetLedger();
  ledger.authorize("user-a", "task-1", "8", 1_000);
  const first = ledger.reserve("user-a", "task-1", "5");
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.remainingCredits, "3");
    assert.equal(first.committedCredits, "5");
  }
  const second = ledger.reserve("user-a", "task-1", "5");
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.reason, "exceeded");
    assert.equal(second.remainingCredits, "3");
  }
  const view = ledger.view("user-a", "task-1");
  assert.ok(view);
  assert.equal(view?.committedCredits, "5");
  assert.equal(view?.remainingCredits, "3");
  assert.equal(view?.callsCommitted, 1);
});

test("decimal ceilings and quotes are compared exactly", () => {
  const ledger = new TaskBudgetLedger();
  ledger.authorize("user-a", "task-1", "0.3", 1_000);
  assert.equal(ledger.reserve("user-a", "task-1", "0.1").ok, true);
  assert.equal(ledger.reserve("user-a", "task-1", "0.2").ok, true);
  assert.equal(ledger.reserve("user-a", "task-1", "0.000001").ok, false);
  const view = ledger.view("user-a", "task-1");
  assert.equal(view?.committedCredits, "0.3");
  assert.equal(view?.remainingCredits, "0");
});

test("released reservations free the ceiling; unknown owners and tasks stay closed", () => {
  const ledger = new TaskBudgetLedger();
  ledger.authorize("user-a", "task-1", "5", 1_000);
  const first = ledger.reserve("user-a", "task-1", "5");
  assert.equal(first.ok, true);
  if (first.ok) first.reservation.release();
  assert.equal(ledger.view("user-a", "task-1")?.committedCredits, "0");
  assert.equal(ledger.reserve("user-b", "task-1", "1").ok, false);
  assert.equal(ledger.reserve("user-a", "task-2", "1").ok, false);
  assert.throws(() => ledger.authorize("user-a", "task-1", "0", 1_000));
});

test("a re-confirmation cannot shrink committed spend and release is idempotent", () => {
  const ledger = new TaskBudgetLedger();
  ledger.authorize("user-a", "task-1", "10", 1_000);
  const reservation = ledger.reserve("user-a", "task-1", "6");
  assert.equal(reservation.ok, true);
  assert.throws(() => ledger.authorize("user-a", "task-1", "5", 2_000));
  if (reservation.ok) {
    reservation.reservation.release();
    reservation.reservation.release();
  }
  assert.deepEqual(ledger.view("user-a", "task-1"), {
    taskId: "task-1",
    maxCredits: "10",
    committedCredits: "0",
    remainingCredits: "10",
    confirmedAt: 1_000,
    callsCommitted: 0,
  });
});
