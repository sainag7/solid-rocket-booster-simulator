import { useEffect, useReducer, useState } from 'react';
import type { FlightView } from './flight-view.js';
import { emptyGhost, ghostReducer } from './ghost.js';

/** Tracks the run to compare against. Like all lab state, it lives in memory only. */
export function useGhost(view: FlightView | null) {
  const [state, dispatch] = useReducer(ghostReducer, emptyGhost);
  const [enabled, setEnabled] = useState(true);
  useEffect(() => { dispatch({ type: 'received', view, nowMs: performance.now() }); }, [view]);
  return {
    enabled, setEnabled, pinned: state.pinned, hasGhost: state.ghost !== null, canPin: state.current !== null,
    shown: enabled ? state.ghost : null,
    pin: () => dispatch({ type: 'pin' }), unpin: () => dispatch({ type: 'unpin' }), clear: () => dispatch({ type: 'clear' }),
  };
}
