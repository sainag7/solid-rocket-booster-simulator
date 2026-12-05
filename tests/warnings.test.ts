import { describe, expect, test } from 'vitest';
import type { FlightMetrics } from '../src/types.js';
import { changeNumber, initialConfiguration } from '../web/configuration.js';
import { calculateFlight } from '../web/flight-view.js';
import { flightWarnings, WARNING_LIMITS } from '../web/warnings.js';
import { c6 } from './helpers.js';

const comfortable: FlightMetrics = {
  apogeeM: 200, maxVelocityMS: 60, machAtMaxVelocity: 0.18, maxMach: 0.18, maxAccelerationG: 14, burnTimeS: 1.9,
  burnoutAltitudeM: 70, burnoutVelocityMS: 60, timeToApogeeS: 6.4, averageThrustToWeight: 5.1, railExitVelocityMS: 17.6,
};
const ids = (metrics: Partial<FlightMetrics>, status: Parameters<typeof flightWarnings>[0] = 'apogee') =>
  flightWarnings(status, { ...comfortable, ...metrics }).map(warning => warning.id);

describe('flight warnings', () => {
  test('the measured C6 reference flight raises none', () => {
    const view = calculateFlight(initialConfiguration(c6), c6);
    expect(flightWarnings(view.flight.status, view.metrics)).toEqual([]);
  });

  test('a metrics-free result raises none', () => {
    expect(flightWarnings('invalid-input', null)).toEqual([]);
  });

  test.each([
    ['thrust-to-weight', { averageThrustToWeight: WARNING_LIMITS.thrustToWeight }, { averageThrustToWeight: 4.99 }, 'low-thrust-to-weight'],
    ['rail exit velocity', { railExitVelocityMS: WARNING_LIMITS.railExitMS }, { railExitVelocityMS: 14.99 }, 'slow-rail-exit'],
    ['acceleration', { maxAccelerationG: WARNING_LIMITS.accelerationG }, { maxAccelerationG: 30.01 }, 'high-acceleration'],
    ['Mach', { maxMach: WARNING_LIMITS.cautionMach }, { maxMach: 0.81 }, 'transonic'],
    ['supersonic Mach', { maxMach: 0.99 }, { maxMach: 1 }, 'supersonic'],
  ] as const)('%s warns just past its limit and not at it', (_name, atLimit, pastLimit, id) => {
    expect(ids(atLimit)).not.toContain(id);
    expect(ids(pastLimit)).toContain(id);
  });

  test('transonic and supersonic messages never appear together', () => {
    expect(ids({ maxMach: 0.9 })).toEqual(['transonic']);
    expect(ids({ maxMach: 1.4 })).toEqual(['supersonic']);
  });

  test('every limit crossed at once is reported, with the values in the message', () => {
    const warnings = flightWarnings('apogee', { ...comfortable, averageThrustToWeight: 2.5, railExitVelocityMS: 9.2, maxAccelerationG: 42.5, maxMach: 0.85 });
    expect(warnings.map(warning => warning.id)).toEqual(['low-thrust-to-weight', 'slow-rail-exit', 'high-acceleration', 'transonic']);
    expect(warnings[0]!.message).toContain('2.5:1');
    expect(warnings[1]!.message).toContain('9.2 m/s');
    expect(warnings[2]!.message).toContain('42.5 g');
    expect(warnings[3]!.message).toContain('Mach 0.85');
  });

  test('a flight that never leaves the pad leaves the explanation to the no-liftoff notice', () => {
    expect(ids({ averageThrustToWeight: 0.4, railExitVelocityMS: null, maxAccelerationG: 0 }, 'no-liftoff')).toEqual([]);
  });

  test('an unreached rail exit is not called slow', () => {
    expect(ids({ railExitVelocityMS: null }, 'simulation-limit')).not.toContain('slow-rail-exit');
  });

  test('a heavy real airframe is flagged for weight and a slow departure', () => {
    const view = calculateFlight(changeNumber(initialConfiguration(c6), 'dryMassKg', 0.3), c6);
    expect(view.flight.status).toBe('apogee');
    expect(flightWarnings(view.flight.status, view.metrics).map(warning => warning.id)).toEqual(['low-thrust-to-weight', 'slow-rail-exit']);
  });
});
