import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { Material, Texture } from 'three';
import { createPace } from './pace';

/**
 * A canvas's pixel ratio, held where its scene keeps the screen's frame rate (three/pace.ts): the canvas takes `dpr`,
 * and <Steady pace={pace} /> inside it feeds the frames.
 *   const steady = useSteady(1.5);
 *   <Canvas dpr={steady.dpr}> <Steady pace={steady.pace} /> … </Canvas>
 * (Through the canvas's own prop, as it puts its pixel ratio back to that whenever it is rendered again.)
 */
export function useSteady(most: number) {
  const max = Math.min(most, Math.max(1, typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1));
  const [dpr, setDpr] = useState(max);
  const pace = useMemo(() => {
    const pace = createPace(max);
    return (ms: number) => {
      const next = pace.frame(ms);
      if (next !== undefined) setDpr(next);
    };
  }, [max]);
  return { dpr, pace };
}

// (`on`: false while the canvas draws on demand only, when the time between two frames says nothing of its speed)
export function Steady({ pace, on = true }: { pace: (ms: number) => void; on?: boolean }) {
  const gl = useThree((state) => state.gl);
  // A shader's errors are read back as it is first used, which waits for it to be built: for development only.
  useLayoutEffect(() => {
    gl.debug.checkShaderErrors = import.meta.env.DEV;
  }, [gl]);
  useFrame((_, delta) => on && pace(delta * 1000));
  return null;
}

const idle = (run: () => void) => (window.requestIdleCallback ? window.requestIdleCallback(run, { timeout: 400 }) : window.setTimeout(run, 50));

/**
 * Gets what is in the scene ready before it is first seen, so nothing is set up in the middle of a scroll: its
 * shaders are compiled in the background (KHR_parallel_shader_compile; hidden things' too), then its textures are
 * sent to the GPU one at a time while the browser is idle. Mounted beside what it warms (inside its Suspense), it runs
 * once that is in; `onWarm` once the shaders are ready.
 */
export function Warm({ onWarm }: { onWarm?: () => void }) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  useEffect(() => {
    let alive = true;
    const textures = new Set<Texture>();
    scene.traverse((object) => {
      const material = (object as { material?: Material | Material[] }).material;
      for (const m of Array.isArray(material) ? material : material ? [material] : []) {
        const values = [...Object.values(m), ...Object.values((m as { uniforms?: Record<string, { value: unknown }> }).uniforms ?? {}).map((u) => u?.value)];
        for (const value of values) {
          const texture = value as (Texture & { isRenderTargetTexture?: boolean }) | null;
          if (texture?.isTexture && texture.image && !texture.isRenderTargetTexture) textures.add(texture);
        }
      }
    });
    const queue = [...textures];
    const next = () => {
      const texture = queue.shift();
      if (!alive || !texture) return;
      gl.initTexture(texture);
      idle(next);
    };
    const done = () => {
      if (!alive) return;
      onWarm?.();
      idle(next);
    };
    gl.compileAsync(scene, camera).then(done, done);
    return () => {
      alive = false;
    };
  }, [gl, scene, camera, onWarm]);
  return null;
}
