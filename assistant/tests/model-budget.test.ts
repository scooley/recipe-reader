import { deepStrictEqual, ok, rejects } from "node:assert/strict";
import { HttpError, StorageUncertain } from "../src/errors.ts";
import { ModelBudget } from "../src/model-budget.ts";
import { MemoryStore } from "../src/storage.ts";

const firstId = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const rates = {
  inputMicrosPerMillion: 1_000_000,
  outputMicrosPerMillion: 2_000_000,
};
const maximum = { inputTokens: 1_000, outputTokens: 500 };
const actual = { inputTokens: 100, outputTokens: 50 };
const signal = () => new AbortController().signal;
const code = (expected: string) => (error: unknown) =>
  error instanceof HttpError && error.code === expected;

function setup(store = new MemoryStore()) {
  let now = Date.parse("2026-11-27T23:00:00Z");
  const budget = new ModelBudget(store, rates, () => now);
  return {
    store,
    budget,
    advance: (value: string) => {
      now = Date.parse(value);
    },
  };
}

async function ledger(store: MemoryStore, month = "2026-11") {
  const result = await store.get(`state/model-budget/${month}.json`);
  ok(result);
  return JSON.parse(new TextDecoder().decode(result.bytes));
}

Deno.test("model budget reserves the full envelope, includes output reasoning, and settles once", async () => {
  const { store, budget } = setup();
  const id = budget.callId(firstId);
  const value = await budget.run(id, maximum, async () => {
    const record = (await ledger(store)).calls[firstId];
    deepStrictEqual(record.state, "dispatched");
    deepStrictEqual(record.maximumMicros, 2_000);
    return { value: "review", usage: actual };
  }, signal());
  deepStrictEqual(value, "review");
  await budget.settle(id, actual);
  deepStrictEqual((await ledger(store)).calls[firstId].actualMicros, 200);
  await rejects(
    budget.run(
      id,
      maximum,
      () => Promise.reject(new Error("must not run")),
      signal(),
    ),
    code("model_call_already_dispatched"),
  );
  await rejects(
    budget.settle(id, { ...actual, outputTokens: 51 }),
    code("model_settlement_conflict"),
  );
  ok(await store.stat("state/model-budget/accounting-error.json"));
});

Deno.test("concurrent reservations share the allowance and duplicate calls cannot dispatch twice", async () => {
  const store = new MemoryStore();
  const budget = new ModelBudget(store, {
    inputMicrosPerMillion: 1_000_000_000,
    outputMicrosPerMillion: 1_000_000_000,
  }, () => Date.parse("2026-11-27T23:00:00Z"));
  const maximum = { inputTokens: 20_000, outputTokens: 2_000 };
  let started!: () => void;
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => started = resolve);
  const wait = new Promise<void>((resolve) => finish = resolve);
  const id = budget.callId(firstId);
  let calls = 0;
  const first = budget.run(id, maximum, async () => {
    calls++;
    started();
    await wait;
    return { value: true, usage: { inputTokens: 10, outputTokens: 5 } };
  }, signal());
  await ready;
  await rejects(
    budget.run(
      budget.callId(secondId),
      maximum,
      () => Promise.reject(new Error("must not run")),
      signal(),
    ),
    code("model_budget_exhausted"),
  );
  await rejects(
    budget.run(
      id,
      maximum,
      () => Promise.reject(new Error("must not run")),
      signal(),
    ),
    code("model_call_already_dispatched"),
  );
  finish();
  await first;
  deepStrictEqual(calls, 1);
});

Deno.test("missing usage and ambiguous transport failures retain full reservations without retry", async () => {
  const { store, budget } = setup();
  await rejects(
    budget.run(
      budget.callId(firstId),
      maximum,
      () => Promise.resolve({ value: "unaccounted", usage: null }),
      signal(),
    ),
    code("model_usage_unknown"),
  );
  const networkError = new Error("simulated ambiguous network outcome");
  await rejects(
    budget.run(
      budget.callId(secondId),
      maximum,
      () => Promise.reject(networkError),
      signal(),
    ),
    (error: unknown) => error === networkError,
  );
  for (const id of [firstId, secondId]) {
    const record = (await ledger(store)).calls[id];
    deepStrictEqual(record.state, "dispatched");
    deepStrictEqual(record.maximumMicros, 2_000);
    deepStrictEqual(record.actualMicros, null);
  }
});

Deno.test("an undispatched midnight crossing moves one reservation before sending", async () => {
  let now = Date.parse("2026-11-30T23:59:59Z");
  class MidnightStore extends MemoryStore {
    crossed = false;
    override async put(...args: Parameters<MemoryStore["put"]>) {
      const etag = await super.put(...args);
      if (!this.crossed && args[0] === "state/model-budget/2026-11.json") {
        this.crossed = true;
        now = Date.parse("2026-12-01T00:00:00Z");
      }
      return etag;
    }
  }
  const store = new MidnightStore();
  const budget = new ModelBudget(store, rates, () => now);
  const id = budget.callId(firstId);
  await budget.run(id, maximum, () => {
    deepStrictEqual(new Date(now).toISOString().slice(0, 7), "2026-12");
    return Promise.resolve({ value: true, usage: actual });
  }, signal());
  const old = (await ledger(store)).calls[firstId];
  const current = (await ledger(store, "2026-12")).calls[firstId];
  deepStrictEqual(old.state, "moved");
  deepStrictEqual(old.movedTo, "2026-12");
  deepStrictEqual(current.state, "settled");
  deepStrictEqual(current.originMonth, "2026-11");
  deepStrictEqual(current.actualMicros, 200);
});

Deno.test("a lost month-handoff reply is reconciled from the original call identity", async () => {
  let now = Date.parse("2026-11-30T23:59:59Z");
  class UncertainHandoffStore extends MemoryStore {
    crossed = false;
    lost = false;
    override async put(...args: Parameters<MemoryStore["put"]>) {
      const etag = await super.put(...args);
      if (!this.crossed) {
        this.crossed = true;
        now = Date.parse("2026-12-01T00:00:00Z");
      }
      if (
        !this.lost &&
        new TextDecoder().decode(args[1]).includes('"state":"moved"')
      ) {
        this.lost = true;
        throw new StorageUncertain("put", args[0]);
      }
      return etag;
    }
  }
  const store = new UncertainHandoffStore();
  const budget = new ModelBudget(store, rates, () => now);
  const id = budget.callId(firstId);
  let calls = 0;
  const invoke = () => {
    calls++;
    return Promise.resolve({ value: true, usage: actual });
  };
  await rejects(budget.run(id, maximum, invoke, signal()), StorageUncertain);
  deepStrictEqual(calls, 0);
  await budget.run(id, maximum, invoke, signal());
  deepStrictEqual(calls, 1);
  deepStrictEqual((await ledger(store)).calls[firstId].state, "moved");
  deepStrictEqual(
    (await ledger(store, "2026-12")).calls[firstId].state,
    "settled",
  );
});

Deno.test("late usage settles the original admission month, and unknown usage does not debit a fresh month", async () => {
  const { store, budget, advance } = setup();
  const id = budget.callId(firstId);
  await rejects(
    budget.run(
      id,
      maximum,
      () => Promise.resolve({ value: true, usage: null }),
      signal(),
    ),
    code("model_usage_unknown"),
  );
  advance("2026-12-01T00:00:00Z");
  await budget.run(
    budget.callId(secondId),
    maximum,
    () => Promise.resolve({ value: true, usage: actual }),
    signal(),
  );
  await budget.settle(id, actual);
  deepStrictEqual((await ledger(store)).calls[firstId].actualMicros, 200);
  deepStrictEqual(Object.keys((await ledger(store, "2026-12")).calls), [
    secondId,
  ]);
});

Deno.test("over-envelope usage freezes model admission across months", async () => {
  const { store, budget, advance } = setup();
  await rejects(
    budget.run(
      budget.callId(firstId),
      maximum,
      () =>
        Promise.resolve({
          value: true,
          usage: { ...actual, outputTokens: 501 },
        }),
      signal(),
    ),
    code("model_accounting_error"),
  );
  advance("2026-12-01T00:00:00Z");
  await rejects(
    budget.run(
      budget.callId(secondId),
      maximum,
      () => Promise.reject(new Error("must not run")),
      signal(),
    ),
    code("model_accounting_error"),
  );
  ok(await store.stat("state/model-budget/accounting-error.json"));
  deepStrictEqual(await store.stat("state/model-budget/2026-12.json"), null);
});

Deno.test("lost dispatch acknowledgement never invokes or automatically repeats a model call", async () => {
  class UncertainDispatchStore extends MemoryStore {
    lost = false;
    override async put(...args: Parameters<MemoryStore["put"]>) {
      const etag = await super.put(...args);
      if (!this.lost) {
        this.lost = true;
        throw new StorageUncertain("put", args[0]);
      }
      return etag;
    }
  }
  const { budget } = setup(new UncertainDispatchStore());
  const id = budget.callId(firstId);
  let calls = 0;
  const invoke = () => {
    calls++;
    return Promise.resolve({ value: true, usage: actual });
  };
  await rejects(budget.run(id, maximum, invoke, signal()), StorageUncertain);
  await rejects(
    budget.run(id, maximum, invoke, signal()),
    code("model_call_already_dispatched"),
  );
  deepStrictEqual(calls, 0);
});

Deno.test("malformed ledgers and the reservation-count bound fail closed before dispatch", async () => {
  const { store, budget } = setup();
  await budget.run(
    budget.callId(firstId),
    maximum,
    () => Promise.resolve({ value: true, usage: actual }),
    signal(),
  );
  const state = await ledger(store);
  const template = state.calls[firstId];
  state.calls = {};
  for (let index = 0; index < 10_000; index++) {
    state
      .calls[
        `11111111-0000-4000-8000-${index.toString(16).padStart(12, "0")}`
      ] = template;
  }
  const key = "state/model-budget/2026-11.json";
  const current = await store.stat(key);
  ok(current);
  const etag = await store.put(
    key,
    new TextEncoder().encode(JSON.stringify(state)),
    "application/json",
    { ifMatch: current.etag },
  );
  await rejects(
    budget.run(
      budget.callId(secondId),
      maximum,
      () => Promise.reject(new Error("must not run")),
      signal(),
    ),
    code("model_ledger_full"),
  );
  await store.put(
    key,
    new TextEncoder().encode(
      '{"schema":1,"month":"2026-11","calls":{"bad":{}}}',
    ),
    "application/json",
    { ifMatch: etag },
  );
  await rejects(
    budget.run(
      budget.callId(secondId),
      maximum,
      () => Promise.reject(new Error("must not run")),
      signal(),
    ),
    code("invalid_model_ledger"),
  );
});
