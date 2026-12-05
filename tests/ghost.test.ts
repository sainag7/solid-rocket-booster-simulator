import { describe, expect, test } from 'vitest';
import { changeNumber, initialConfiguration } from '../web/configuration.js';
import { calculateFlight } from '../web/flight-view.js';
import type { FlightView, PlotSample } from '../web/flight-view.js';
import { describeDelta, emptyGhost, GESTURE_GAP_MS, ghostReducer, metricDelta, valueAt } from '../web/ghost.js';
import type { GhostAction, GhostState } from '../web/ghost.js';
import { c6 } from './helpers.js';

const base = initialConfiguration(c6);
const views: FlightView[] = [base, changeNumber(base, 'dryMassKg', 0.08), changeNumber(base, 'dryMassKg', 0.09), changeNumber(base, 'dryMassKg', 0.1)]
  .map(configuration => calculateFlight(configuration, c6));
const [first, second, third, fourth] = views as [FlightView, FlightView, FlightView, FlightView];
const run = (actions: GhostAction[], from: GhostState = emptyGhost) => actions.reduce(ghostReducer, from);
const received = (view: FlightView | null, nowMs: number): GhostAction => ({ type: 'received', view, nowMs });
const SETTLED = GESTURE_GAP_MS + 1;

describe('ghost baseline', () => {
  test('the first result has nothing to compare with', () => {
    const state = run([received(first, 0)]);
    expect(state.current).toBe(first);
    expect(state.ghost).toBeNull();
  });

  test('a later, separate change ghosts the run before it', () => {
    const state = run([received(first, 0), received(second, SETTLED)]);
    expect(state).toMatchObject({ current: second, ghost: first });
  });

  test('results arriving mid-gesture keep the baseline from before the gesture', () => {
    const state = run([received(first, 0), received(second, SETTLED), received(third, SETTLED + 100), received(fourth, SETTLED + 200)]);
    expect(state).toMatchObject({ current: fourth, ghost: first });
  });

  test('the first change always ghosts the opening run, even straight after load', () => {
    expect(run([received(first, 0), received(second, 10)]).ghost).toBe(first);
  });

  test('after the gesture settles, the next change ghosts the settled run', () => {
    const state = run([received(first, 0), received(second, SETTLED), received(third, SETTLED + 100), received(fourth, SETTLED + 100 + SETTLED)]);
    expect(state).toMatchObject({ current: fourth, ghost: third });
  });

  test('a retry of the same configuration, a repeat, or a failed calculation changes nothing', () => {
    const settled = run([received(first, 0), received(second, SETTLED)]);
    const retried = { ...second, flight: { ...second.flight } };
    expect(ghostReducer(settled, received(second, 5 * SETTLED))).toBe(settled);
    expect(ghostReducer(settled, received(null, 5 * SETTLED))).toBe(settled);
    expect(run([received(retried, 5 * SETTLED)], settled)).toMatchObject({ current: retried, ghost: first });
  });
});

describe('pin and clear', () => {
  test('pinning holds the comparison across several changes', () => {
    const state = run([received(first, 0), { type: 'pin' }, received(second, SETTLED), received(third, 3 * SETTLED)]);
    expect(state).toMatchObject({ pinned: true, ghost: first, current: third });
  });

  test('pinning after a change compares against the pinned run, then unpinning resumes following', () => {
    const pinned = run([received(first, 0), received(second, SETTLED), { type: 'pin' }, received(third, 3 * SETTLED)]);
    expect(pinned).toMatchObject({ pinned: true, ghost: second, current: third });
    const resumed = run([{ type: 'unpin' }, received(fourth, 6 * SETTLED)], pinned);
    expect(resumed).toMatchObject({ pinned: false, ghost: third, current: fourth });
  });

  test('pinning before any result does nothing', () => {
    expect(ghostReducer(emptyGhost, { type: 'pin' })).toBe(emptyGhost);
  });

  test('clearing removes the ghost and the pin, and the next change starts a new one', () => {
    const cleared = run([received(first, 0), received(second, SETTLED), { type: 'pin' }, { type: 'clear' }]);
    expect(cleared).toMatchObject({ pinned: false, ghost: null, current: second });
    expect(run([received(third, 3 * SETTLED)], cleared).ghost).toBe(second);
  });
});

describe('reading the ghost', () => {
  const point = (timeS: number, altitudeM: number | null): PlotSample => ({ timeS, thrustN: timeS * 2, altitudeM, velocityMS: null, accelerationG: null, cumulativeImpulseNs: 0 });
  const data = [point(0, 0), point(1, 10), point(2, null), point(4, 40)];

  test('interpolates between samples and returns exact values on a sample', () => {
    expect(valueAt(data, 'altitudeM', 0.5)).toBe(5);
    expect(valueAt(data, 'altitudeM', 1)).toBe(10);
    expect(valueAt(data, 'thrustN', 3)).toBe(6);
    expect(valueAt(data, 'altitudeM', 0)).toBe(0);
  });

  test('is null outside the series and across missing values', () => {
    expect(valueAt(data, 'altitudeM', -0.1)).toBeNull();
    expect(valueAt(data, 'altitudeM', 4.1)).toBeNull();
    expect(valueAt(data, 'altitudeM', NaN)).toBeNull();
    expect(valueAt(data, 'altitudeM', 1.5)).toBeNull();
    expect(valueAt(data, 'altitudeM', 2)).toBeNull();
    expect(valueAt([], 'thrustN', 0)).toBeNull();
  });

  test('reads real flight data to the same apogee the metrics report', () => {
    expect(valueAt(first.data, 'altitudeM', first.metrics!.timeToApogeeS!)).toBeCloseTo(first.metrics!.apogeeM!, 6);
  });

  test('describes metric changes in signed text', () => {
    expect(describeDelta(metricDelta(205.46, 194.381), 'm')).toBe('+11.1 m from previous run');
    expect(describeDelta(metricDelta(100, 1234.56), 'm')).toBe('−1,134.6 m from previous run');
    expect(describeDelta(metricDelta(10.02, 10), 'm/s')).toBe('No change from previous run');
    expect(describeDelta(metricDelta(null, 10), 'm')).toBeNull();
    expect(describeDelta(metricDelta(10, undefined), 'm')).toBeNull();
    expect(describeDelta(Infinity, 'm')).toBeNull();
  });

  test('a heavier airframe really does lower the apogee the delta reports', () => {
    expect(describeDelta(metricDelta(second.metrics!.apogeeM, first.metrics!.apogeeM), 'm')).toMatch(/^−/);
  });
});
