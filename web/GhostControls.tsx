interface Props {
  enabled: boolean; hasGhost: boolean; pinned: boolean; canPin: boolean;
  onEnabled: (enabled: boolean) => void; onPin: () => void; onUnpin: () => void; onClear: () => void;
}

export function GhostControls({ enabled, hasGhost, pinned, canPin, onEnabled, onPin, onUnpin, onClear }: Props) {
  const message = !enabled ? 'Comparison is off.' : !hasGhost ? 'Change any control and the previous run appears here as a faded line.' :
    pinned ? 'Faded lines show the pinned run.' : 'Faded lines show your previous run. Pin this run to keep comparing against it.';
  return <div className="ghost-controls">
    <label className="ghost-toggle"><input type="checkbox" checked={enabled} onChange={event => onEnabled(event.target.checked)} /><span>Show previous run</span></label>
    {pinned ? <button type="button" className="text-button" onClick={onUnpin}>Unpin run</button>
      : <button type="button" className="text-button" disabled={!canPin} onClick={onPin}>Pin this run</button>}
    <button type="button" className="text-button" disabled={!hasGhost} onClick={onClear}>Clear ghost</button>
    <p role="status"><i className="ghost-swatch" aria-hidden="true" />{message}</p>
  </div>;
}
