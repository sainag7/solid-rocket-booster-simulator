import type { FlightMetrics, SimulationStatus } from '../src/types.js';

export interface FlightWarning { readonly id: string; readonly title: string; readonly message: string }

/** Thresholds from starter.md §5.2. A flight that crosses one still runs; the UI only explains. */
export const WARNING_LIMITS = { thrustToWeight: 5, railExitMS: 15, accelerationG: 30, cautionMach: 0.8, supersonicMach: 1 } as const;

const digits = (value: number, decimals: number) => value.toLocaleString('en-US', { maximumFractionDigits: decimals });

export function flightWarnings(status: SimulationStatus, metrics: FlightMetrics | null): FlightWarning[] {
  if (!metrics) return [];
  const warnings: FlightWarning[] = [];
  // A flight that never left the pad already has its own explanation.
  if (status !== 'no-liftoff') {
    if (metrics.averageThrustToWeight < WARNING_LIMITS.thrustToWeight) warnings.push({
      id: 'low-thrust-to-weight', title: 'Low thrust-to-weight',
      message: `Average thrust-to-weight is ${digits(metrics.averageThrustToWeight, 2)}:1. Rockets generally want around ${WARNING_LIMITS.thrustToWeight}:1 to leave the rail with enough airspeed for the fins to work.`,
    });
    if (metrics.railExitVelocityMS !== null && metrics.railExitVelocityMS < WARNING_LIMITS.railExitMS) warnings.push({
      id: 'slow-rail-exit', title: 'Slow off the rail',
      message: `The rocket leaves the rail at ${digits(metrics.railExitVelocityMS, 1)} m/s, which makes it sensitive to wind on departure. About ${WARNING_LIMITS.railExitMS} m/s or more is safer.`,
    });
  }
  if (metrics.maxAccelerationG > WARNING_LIMITS.accelerationG) warnings.push({
    id: 'high-acceleration', title: 'High acceleration',
    message: `Peak net acceleration is ${digits(metrics.maxAccelerationG, 1)} g. Above ${WARNING_LIMITS.accelerationG} g is structurally demanding on the airframe and recovery system.`,
  });
  if (metrics.maxMach >= WARNING_LIMITS.supersonicMach) warnings.push({
    id: 'supersonic', title: 'Supersonic flight',
    message: `Peak speed reaches Mach ${digits(metrics.maxMach, 2)}. This model has no wave drag, so speed and apogee are likely overestimated. Treat these numbers as rough.`,
  });
  else if (metrics.maxMach > WARNING_LIMITS.cautionMach) warnings.push({
    id: 'transonic', title: 'Near the speed of sound',
    message: `Peak speed reaches Mach ${digits(metrics.maxMach, 2)}. Constant-Cd drag loses accuracy transonic, so treat these numbers as rough.`,
  });
  return warnings;
}
