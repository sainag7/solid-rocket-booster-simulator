import type { FlightView, PlotSample } from './flight-view.js';

/** Results arriving closer together than this belong to one drag or key-repeat gesture. */
export const GESTURE_GAP_MS = 500;

export interface GhostState {
  readonly current: FlightView | null;
  readonly receivedAtMs: number;
  readonly ghost: FlightView | null;
  readonly pinned: boolean;
}
export const emptyGhost: GhostState = { current: null, receivedAtMs: 0, ghost: null, pinned: false };
export type GhostAction =
  | { readonly type: 'received'; readonly view: FlightView | null; readonly nowMs: number }
  | { readonly type: 'pin' } | { readonly type: 'unpin' } | { readonly type: 'clear' };

/**
 * The ghost is the run before the latest change. Mid-drag results would otherwise
 * make it trail the pointer by one step, so a result that follows another within
 * GESTURE_GAP_MS keeps the baseline from before the gesture. A pinned run stays put.
 */
export function ghostReducer(state: GhostState, action: GhostAction): GhostState {
  switch (action.type) {
    case 'received': {
      const { view, nowMs } = action;
      if (!view || view === state.current) return state;
      // Recalculating an identical configuration (Retry) is not a change worth comparing.
      if (state.current?.configuration === view.configuration) return { ...state, current: view, receivedAtMs: nowMs };
      const sameGesture = state.ghost !== null && nowMs - state.receivedAtMs < GESTURE_GAP_MS;
      return { ...state, current: view, receivedAtMs: nowMs, ghost: state.pinned || sameGesture ? state.ghost : state.current ?? state.ghost };
    }
    case 'pin': return state.current ? { ...state, pinned: true, ghost: state.current } : state;
    case 'unpin': return { ...state, pinned: false };
    case 'clear': return { ...state, ghost: null, pinned: false };
  }
}

export type GhostChannel = 'thrustN' | 'altitudeM' | 'velocityMS' | 'accelerationG';
/** Linear interpolation of a sorted plot series; null outside it or beside a gap. */
export function valueAt(data: readonly PlotSample[], channel: GhostChannel, timeS: number): number | null {
  const last = data.length - 1;
  if (last < 0 || !(timeS >= data[0]!.timeS) || timeS > data[last]!.timeS) return null;
  let low = 0, high = last;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (data[middle]!.timeS < timeS) low = middle + 1;
    else high = middle;
  }
  const right = data[low]!;
  if (right.timeS === timeS || low === 0) return right[channel];
  const left = data[low - 1]!;
  const a = left[channel], b = right[channel];
  if (a === null || b === null) return null;
  return a + (b - a) * (timeS - left.timeS) / (right.timeS - left.timeS);
}

export function metricDelta(current: number | null | undefined, previous: number | null | undefined): number | null {
  return current == null || previous == null ? null : current - previous;
}
/** Signed text, so direction never depends on color. */
export function describeDelta(delta: number | null, unit: string, decimals = 1): string | null {
  if (delta === null || !Number.isFinite(delta)) return null;
  if (Math.abs(delta) < 0.5 * 10 ** -decimals) return 'No change from previous run';
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta).toLocaleString('en-US', { maximumFractionDigits: decimals })} ${unit} from previous run`;
}
