import { HttpError, StorageConflict } from "./errors.ts";
import type { ObjectStore } from "./storage.ts";

export interface ModelPrices {
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelCallId {
  month: string;
  callId: string;
}

interface CallRecord {
  originMonth: string;
  envelope: TokenUsage;
  prices: ModelPrices;
  maximumMicros: number;
  state: "reserved" | "dispatched" | "settled" | "moved";
  claimId: string | null;
  movedTo: string | null;
  usage: TokenUsage | null;
  actualMicros: number | null;
}

interface Ledger {
  schema: 1;
  month: string;
  calls: Record<string, CallRecord>;
}

const ALLOWANCE_MICROS = 25_000_000;
const MAX_CALLS = 10_000;
const ACCOUNTING_FENCE = "state/model-budget/accounting-error.json";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const monthPattern = /^[2-9]\d{3}-(?:0[1-9]|1[0-2])$/;

function error(code: string, message: string, status = 503): never {
  throw new HttpError(status, code, message);
}

function whole(value: unknown, minimum = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= minimum;
}

function usage(value: unknown): value is TokenUsage {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 2 && whole(record.inputTokens) &&
    whole(record.outputTokens);
}

function prices(value: unknown): value is ModelPrices {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 2 &&
    whole(record.inputMicrosPerMillion, 1) &&
    whole(record.outputMicrosPerMillion, 1);
}

function cost(tokens: TokenUsage, rates: ModelPrices): number {
  const numerator =
    BigInt(tokens.inputTokens) * BigInt(rates.inputMicrosPerMillion) +
    BigInt(tokens.outputTokens) * BigInt(rates.outputMicrosPerMillion);
  const result = (numerator + 999_999n) / 1_000_000n;
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
    error("model_accounting_error", "Model cost exceeds the accounting range");
  }
  return Number(result);
}

function envelope(value: TokenUsage): void {
  if (
    !usage(value) || value.inputTokens < 1 || value.inputTokens > 128_000 ||
    value.outputTokens < 1 || value.outputTokens > 8_000
  ) {
    error(
      "invalid_model_envelope",
      "Model token envelope exceeds the verified call bounds",
    );
  }
}

function parseLedger(bytes: Uint8Array, month: string): Ledger {
  function invalid(): never {
    error("invalid_model_ledger", "Model budget ledger failed validation");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    invalid();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const root = value as Record<string, unknown>;
  if (
    Object.keys(root).length !== 3 || root.schema !== 1 ||
    root.month !== month ||
    !root.calls || typeof root.calls !== "object" || Array.isArray(root.calls)
  ) invalid();
  const calls: Record<string, CallRecord> = {};
  const entries = Object.entries(root.calls);
  if (entries.length > MAX_CALLS) invalid();
  for (const [id, value] of entries) {
    if (
      !uuid.test(id) || !value || typeof value !== "object" ||
      Array.isArray(value)
    ) invalid();
    const item = value as Record<string, unknown>;
    if (
      Object.keys(item).length !== 9 ||
      typeof item.originMonth !== "string" ||
      !monthPattern.test(item.originMonth) ||
      item.originMonth > month || !usage(item.envelope) ||
      !prices(item.prices) ||
      !whole(item.maximumMicros, 1) ||
      cost(item.envelope, item.prices) !== item.maximumMicros ||
      !(item.claimId === null ||
        typeof item.claimId === "string" && uuid.test(item.claimId))
    ) invalid();
    envelope(item.envelope);
    const state = item.state;
    if (
      state !== "reserved" && state !== "dispatched" && state !== "settled" &&
      state !== "moved"
    ) invalid();
    if (
      (state === "dispatched" || state === "settled") !==
        (item.claimId !== null) ||
      (state === "moved"
        ? typeof item.movedTo !== "string" ||
          !monthPattern.test(item.movedTo) || item.movedTo <= month
        : item.movedTo !== null) ||
      (state === "settled"
        ? !usage(item.usage) || !whole(item.actualMicros) ||
          cost(item.usage, item.prices) !== item.actualMicros
        : item.usage !== null || item.actualMicros !== null)
    ) invalid();
    calls[id] = {
      originMonth: item.originMonth,
      envelope: item.envelope,
      prices: item.prices,
      maximumMicros: item.maximumMicros,
      state,
      claimId: item.claimId,
      movedTo: state === "moved" ? String(item.movedTo) : null,
      usage: state === "settled" && usage(item.usage) ? item.usage : null,
      actualMicros: state === "settled" && whole(item.actualMicros)
        ? item.actualMicros
        : null,
    };
  }
  return { schema: 1, month, calls };
}

export class ModelBudget {
  constructor(
    private readonly store: ObjectStore,
    private readonly rates: ModelPrices,
    private readonly clock: () => number = Date.now,
  ) {
    if (!prices(rates)) {
      error(
        "invalid_model_prices",
        "Verified positive model prices are required",
      );
    }
    this.rates = { ...rates };
  }

  // Persist this identity with the owning operation before any model dispatch.
  callId(callId = crypto.randomUUID()): ModelCallId {
    if (!uuid.test(callId)) {
      error("invalid_model_call", "Invalid model call identity");
    }
    return { callId, month: this.month() };
  }

  async run<T>(
    id: ModelCallId,
    maximum: TokenUsage,
    invoke: () => Promise<{ value: T; usage: TokenUsage | null }>,
    signal: AbortSignal,
  ): Promise<T> {
    this.checkId(id);
    envelope(maximum);
    id = { ...id };
    maximum = { ...maximum };
    let current = { ...id };
    for (let hop = 0; hop < 32; hop++) {
      signal.throwIfAborted();
      await this.checkAccounting(signal);
      const claimId = crypto.randomUUID();
      const prepared = await this.update(current.month, (ledger) => {
        let call = ledger.calls[id.callId];
        if (!call) {
          if (Object.keys(ledger.calls).length >= MAX_CALLS) {
            error(
              "model_ledger_full",
              "Monthly model ledger has 10,000 reservations",
              429,
            );
          }
          call = {
            originMonth: id.month,
            envelope: maximum,
            prices: { ...this.rates },
            maximumMicros: cost(maximum, this.rates),
            state: "reserved",
            claimId: null,
            movedTo: null,
            usage: null,
            actualMicros: null,
          };
          ledger.calls[id.callId] = call;
        }
        if (
          call.originMonth !== id.month ||
          call.envelope.inputTokens !== maximum.inputTokens ||
          call.envelope.outputTokens !== maximum.outputTokens ||
          call.prices.inputMicrosPerMillion !==
            this.rates.inputMicrosPerMillion ||
          call.prices.outputMicrosPerMillion !==
            this.rates.outputMicrosPerMillion
        ) {
          error(
            "model_call_conflict",
            "Model call identity has a different reservation",
            409,
          );
        }
        if (call.state === "moved") {
          return { movedTo: call.movedTo, claimed: false };
        }
        if (call.state !== "reserved") {
          error(
            "model_call_already_dispatched",
            "Model call cannot be automatically repeated",
            409,
          );
        }
        const month = this.month();
        if (current.month > month) {
          error("model_clock_error", "Model admission clock moved backwards");
        }
        if (current.month !== month) {
          // Release first, with an immutable forward pointer; recovery cannot reserve both months.
          call.state = "moved";
          call.movedTo = month;
          return { movedTo: month, claimed: false };
        }
        const committed = Object.values(ledger.calls).reduce(
          (sum, item) =>
            sum +
            (item.state === "moved"
              ? 0
              : item.actualMicros ?? item.maximumMicros),
          0,
        );
        if (!Number.isSafeInteger(committed) || committed > ALLOWANCE_MICROS) {
          error(
            "model_budget_exhausted",
            "Shared monthly model allowance is exhausted",
            429,
          );
        }
        call.state = "dispatched";
        call.claimId = claimId;
        return { movedTo: null, claimed: true };
      }, signal);
      if (!prepared.claimed) {
        if (!prepared.movedTo) {
          error("invalid_model_ledger", "Model month handoff is missing");
        }
        current = { callId: id.callId, month: prepared.movedTo };
        continue;
      }
      await this.checkAccounting(signal);
      signal.throwIfAborted();
      if (this.month() !== current.month) {
        await this.update(current.month, (ledger) => {
          const call = ledger.calls[id.callId];
          if (call?.state !== "dispatched" || call.claimId !== claimId) {
            error(
              "model_call_conflict",
              "Undispatched model claim changed",
              409,
            );
          }
          call.state = "reserved";
          call.claimId = null;
        }, signal);
        continue;
      }
      const result = await invoke();
      if (result.usage === null || result.usage === undefined) {
        error(
          "model_usage_unknown",
          "Model usage is unknown; the full reservation remains held",
          502,
        );
      }
      await this.settle(id, result.usage);
      return result.value;
    }
    error(
      "model_month_handoff_limit",
      "Model reservation requires explicit month-handoff recovery",
    );
  }

  async settle(id: ModelCallId, actual: TokenUsage): Promise<void> {
    this.checkId(id);
    id = { ...id };
    actual = { ...actual };
    const signal = AbortSignal.timeout(8_000);
    let current = { ...id };
    for (let hop = 0; hop < 32; hop++) {
      const ledger = await this.load(current.month, signal);
      const call = ledger.value.calls[id.callId];
      if (!call || call.originMonth !== id.month) {
        error("model_call_missing", "Model reservation is missing");
      }
      if (call.state === "moved" && call.movedTo) {
        current = { callId: id.callId, month: call.movedTo };
        continue;
      }
      if (
        !usage(actual) || actual.inputTokens > call.envelope.inputTokens ||
        actual.outputTokens > call.envelope.outputTokens
      ) {
        await this.freeze(id, usage(actual) ? actual : null, signal);
        error(
          "model_accounting_error",
          "Model usage exceeds its reservation or is invalid",
        );
      }
      try {
        await this.update(current.month, (ledger) => {
          const record = ledger.calls[id.callId];
          if (
            !record || record.originMonth !== id.month ||
            (record.state !== "dispatched" && record.state !== "settled")
          ) {
            error(
              "model_call_conflict",
              "Only a dispatched model call can be settled",
              409,
            );
          }
          if (
            record.state === "settled" &&
            (record.usage?.inputTokens !== actual.inputTokens ||
              record.usage.outputTokens !== actual.outputTokens)
          ) {
            error(
              "model_settlement_conflict",
              "Model call already has different usage",
              409,
            );
          }
          record.state = "settled";
          record.usage = { ...actual };
          record.actualMicros = cost(actual, record.prices);
        }, signal);
      } catch (failure) {
        if (
          failure instanceof HttpError &&
          failure.code === "model_settlement_conflict"
        ) {
          await this.freeze(id, actual, signal);
        }
        throw failure;
      }
      return;
    }
    error(
      "model_month_handoff_limit",
      "Model settlement requires explicit month-handoff recovery",
    );
  }

  private month(): string {
    const value = new Date(this.clock()).toISOString().slice(0, 7);
    if (!monthPattern.test(value)) {
      error("model_clock_error", "Invalid model admission month");
    }
    return value;
  }

  private checkId(id: ModelCallId): void {
    if (!uuid.test(id.callId) || !monthPattern.test(id.month)) {
      error("invalid_model_call", "Invalid model call identity");
    }
  }

  private async checkAccounting(signal: AbortSignal): Promise<void> {
    if (await this.store.stat(ACCOUNTING_FENCE, { signal })) {
      error(
        "model_accounting_error",
        "Model calls are frozen pending accounting investigation",
      );
    }
  }

  private async freeze(
    id: ModelCallId,
    reportedUsage: TokenUsage | null,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await this.store.put(
        ACCOUNTING_FENCE,
        new TextEncoder().encode(JSON.stringify({ ...id, reportedUsage })),
        "application/json",
        { ifNoneMatch: true },
        { signal },
      );
    } catch (error) {
      if (!(error instanceof StorageConflict)) throw error;
    }
  }

  private async load(month: string, signal: AbortSignal) {
    const stored = await this.store.get(`state/model-budget/${month}.json`, {
      signal,
    });
    const value: Ledger = stored
      ? parseLedger(stored.bytes, month)
      : { schema: 1, month, calls: {} };
    return {
      value,
      etag: stored?.etag,
    };
  }

  private async update<T>(
    month: string,
    change: (ledger: Ledger) => T,
    signal: AbortSignal,
  ): Promise<T> {
    for (let attempt = 0; attempt < 8; attempt++) {
      signal.throwIfAborted();
      const ledger = await this.load(month, signal);
      const result = change(ledger.value);
      try {
        await this.store.put(
          `state/model-budget/${month}.json`,
          new TextEncoder().encode(JSON.stringify(ledger.value)),
          "application/json",
          ledger.etag ? { ifMatch: ledger.etag } : { ifNoneMatch: true },
          { signal },
        );
        return result;
      } catch (error) {
        if (!(error instanceof StorageConflict)) throw error;
      }
    }
    error(
      "model_budget_busy",
      "Model budget changed repeatedly; retry the owning operation",
      429,
    );
  }
}
