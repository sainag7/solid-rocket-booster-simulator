import { useEffect, useRef, useState } from 'react';
import type { Configuration } from './configuration.js';
import type { CameraMode } from './scene-scale.js';
import type { Quality } from './scene/contracts.js';
import { SceneRuntime } from './scene/runtime.browser.js';
import type { RuntimeStatus } from './scene/runtime.browser.js';
import type { Playback } from './use-playback.js';

interface Props {
  configuration: Configuration; playback: Playback; cutaway: boolean; resetCamera: number; pending: boolean; cameraMode: CameraMode;
  quality: Quality; photoMode: boolean; onStatus?: (status: RuntimeStatus) => void; onPhotoExit?: () => void;
}

/** Thin React host: one SceneRuntime (and one WebGL context) per mount; prop changes become runtime calls. */
export default function RocketScene(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props); latest.current = props;
  const runtime = useRef<SceneRuntime | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let instance: SceneRuntime;
    try {
      instance = new SceneRuntime({
        container, quality: latest.current.quality, onError: setError,
        onStatus: status => latest.current.onStatus?.(status),
        onPhotoExit: () => latest.current.onPhotoExit?.(),
        playback: { read: () => { const p = latest.current; return { timeS: p.playback.clock.current, evaluate: p.playback.evaluate, playing: p.playback.playing, pending: p.pending }; } },
      });
    } catch {
      setError('3D is unavailable in this browser. Launch, timeline, telemetry, and charts still work.');
      return;
    }
    runtime.current = instance;
    instance.setRocket(latest.current.configuration, latest.current.cutaway);
    instance.setCameraMode(latest.current.cameraMode);
    instance.setPhotoMode(latest.current.photoMode);
    return () => { runtime.current = null; instance.dispose(); };
  }, []);
  useEffect(() => { runtime.current?.setRocket(props.configuration, props.cutaway); }, [props.configuration, props.cutaway]);
  useEffect(() => { runtime.current?.setQuality(props.quality); }, [props.quality]);
  useEffect(() => { runtime.current?.setCameraMode(props.cameraMode); }, [props.cameraMode]);
  useEffect(() => { runtime.current?.setPhotoMode(props.photoMode); }, [props.photoMode]);
  const firstReset = useRef(props.resetCamera);
  useEffect(() => { if (props.resetCamera !== firstReset.current) runtime.current?.resetCamera(); }, [props.resetCamera]);
  return <div className="rocket-scene" ref={host}>{error && <div className="scene-fallback" role="status">{error}</div>}</div>;
}
