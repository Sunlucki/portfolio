/**
 * Holds a scene's frame rate by its resolution: the particles, the shaders and the effects stay as they are, and a
 * device whose GPU cannot draw them at the screen's rate gets fewer pixels of them instead of fewer frames. Fed every
 * frame's length, it answers with a new pixel ratio when the scene should change to it (three/Steady.tsx applies it).
 *
 * - The screen's own frame is the shortest steady one seen (16.7 ms at most: a scene slow from its first frame is
 *   still measured against 60 a second).
 * - Slow for two windows running (their median: one long frame is not slowness), it steps down by a fifth.
 * - A step that does not help is taken twice more (frames come in whole screen refreshes, so a step can help without
 *   showing); if three in a row have not, the GPU is not what is slow: back to where it was, for good.
 * - Steady for a long while below the most it may be, it tries one step up, once.
 * - A lone frame over 100 ms is a pause (the scene off screen, the tab hidden, something loading), not a slow frame;
 *   one after another, they are a scene at a few frames a second, and count.
 */
const WINDOW = 40; // frames
const STEP = 0.8;
const SLOW = 1.3; // a window this many screen frames long is slow
const STEADY = 1.1;

export function createPace(max: number, min = Math.min(max, 0.7)) {
  const frames: number[] = [];
  let dpr = max;
  let last = 0;
  let beat = 1000 / 60;
  let slow = 0;
  let steady = 0;
  let rises = 1;
  let locked = false;
  let trial: { from: number; median: number; steps: number; windows: number } | null = null;
  const down = () => (dpr = Math.max(min, dpr * STEP));

  return {
    get dpr() {
      return dpr;
    },
    /** A frame took `ms`; the pixel ratio to change to, if any. */
    frame(ms: number): number | undefined {
      const paused = ms > 100 && last <= 100;
      last = ms;
      if (paused) return;
      if (frames.push(ms) < WINDOW) return;
      const median = frames.sort((a, b) => a - b)[WINDOW >> 1];
      frames.length = 0;
      beat = Math.min(beat, Math.max(1000 / 165, median));
      const late = median > beat * SLOW;

      if (trial) {
        if (++trial.windows < 2) return;
        if (!late || median < trial.median * 0.9) trial = null; // it helped
        else if (trial.steps < 3 && dpr > min) {
          trial.steps++;
          trial.windows = 0;
          return down();
        } else {
          locked = true;
          dpr = trial.from;
          trial = null;
          return dpr;
        }
      }
      if (locked) return;
      if (late) {
        steady = 0;
        if (++slow < 2 || dpr <= min) return;
        slow = 0;
        trial = { from: dpr, median, steps: 1, windows: 0 };
        return down();
      }
      slow = 0;
      if (median > beat * STEADY || dpr >= max || !rises || ++steady < 12) return;
      steady = 0;
      rises--;
      return (dpr = Math.min(max, dpr / STEP));
    },
  };
}
