import type { FlightWarning } from './warnings.js';

export function FlightWarnings({ warnings }: { warnings: readonly FlightWarning[] }) {
  if (warnings.length === 0) return null;
  return <section className="flight-warnings" aria-labelledby="flight-warnings-title">
    <h2 id="flight-warnings-title">Worth a look</h2>
    <ul>{warnings.map(warning => <li key={warning.id}><strong>{warning.title}.</strong> {warning.message}</li>)}</ul>
  </section>;
}
