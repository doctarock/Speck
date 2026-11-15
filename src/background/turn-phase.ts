// The conversational turn the user is in, reported by the voice interface:
//
//   listening  the user is addressing Speck (after the wake word, or answering a
//              question). Background cognition waits, and no queued task starts:
//              the user's request is moments away and should get the model first.
//   speaking   Speck is reading a reply aloud. Background cognition waits (on a
//              small machine it competes with speech for the CPU); queued work may run.
//   idle       nothing voice-related is happening.
//
// A phase is a lease, not a switch: the interface must refresh it, so a closed or
// crashed page can never hold background work off for long. The queue hold has its
// own ceiling, so long dictation can't starve queued tasks either.

import type { BackgroundScheduler } from "./scheduler.js";

export const TURN_PHASES = ["idle", "listening", "speaking"] as const;
export type TurnPhaseName = (typeof TURN_PHASES)[number];

export interface TurnPhaseState {
  phase: TurnPhaseName;
  source: string | null;
  since: number | null;
  expiresAt: number | null;
  holdsBackground: boolean;
  holdsQueue: boolean;
}

export interface TurnPhaseOptions {
  /** How long a reported phase lasts without a refresh. */
  ttlMs?: number;
  /** Longest stretch the queue is held for one listening phase. */
  maxQueueHoldMs?: number;
  now?: () => number;
}

export function isTurnPhase(value: unknown): value is TurnPhaseName {
  return typeof value === "string" && (TURN_PHASES as readonly string[]).includes(value);
}

export class TurnPhase {
  private phase: TurnPhaseName = "idle";
  private source: string | null = null;
  private since: number | null = null;
  private expiresAt: number | null = null;
  private release: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly ttlMs: number;
  private readonly maxQueueHoldMs: number;
  private readonly now: () => number;

  constructor(private readonly scheduler: BackgroundScheduler, options: TurnPhaseOptions = {}) {
    this.ttlMs = options.ttlMs ?? 20_000;
    this.maxQueueHoldMs = options.maxQueueHoldMs ?? 120_000;
    this.now = options.now ?? Date.now;
  }

  /** Report (or refresh) the current phase. */
  set(phase: TurnPhaseName, source = "voice"): TurnPhaseState {
    this.expire();
    if (phase === "idle") {
      this.clear();
      return this.state();
    }
    const at = this.now();
    if (phase !== this.phase) this.since = at;
    this.phase = phase;
    this.source = source;
    this.expiresAt = at + this.ttlMs;
    this.release ??= this.scheduler.beginForeground();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.expire(), this.ttlMs + 50);
    this.timer.unref?.();
    return this.state();
  }

  /** Whether queued tasks should wait before starting (listening, within the ceiling). */
  get holdsQueue(): boolean {
    this.expire();
    return this.phase === "listening" && this.since !== null && this.now() - this.since < this.maxQueueHoldMs;
  }

  state(): TurnPhaseState {
    this.expire();
    return {
      phase: this.phase,
      source: this.source,
      since: this.since,
      expiresAt: this.expiresAt,
      holdsBackground: this.release !== null,
      holdsQueue: this.holdsQueue
    };
  }

  private expire(): void {
    if (this.expiresAt !== null && this.now() >= this.expiresAt) this.clear();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.release?.();
    this.release = null;
    this.phase = "idle";
    this.source = null;
    this.since = null;
    this.expiresAt = null;
  }
}
