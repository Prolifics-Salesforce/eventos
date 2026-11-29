import type { CSSProperties } from "react";
import { Brand } from "./brand";

type Tone = "white" | "navy" | "blue" | "cyan" | "teal" | "orange";

/** One cube in real 3D: six faces, each shaded from the cube's own colour. */
function Cube({ tone, at, style }: { tone: Tone; at?: [number, number, number]; style?: CSSProperties }) {
  const pos = at ? ({ "--x": at[0], "--y": at[1], "--z": at[2] } as CSSProperties) : {};
  return (
    <div className={`cube ${tone}`} style={{ ...pos, ...style }}>
      <i className="f front" /><i className="f back" /><i className="f right" /><i className="f left" /><i className="f top" /><i className="f bottom" />
    </div>
  );
}

// A stepped block, tallest at the back corner, as in the Prolifics banners' building-block motif.
const HEIGHTS = [[3, 3, 2], [3, 2, 1], [2, 1, 1]];
const TONES: Record<string, Tone> = {
  "0,0,2": "navy", "1,0,2": "blue", "0,1,2": "cyan", "2,0,1": "orange", "0,2,1": "orange",
  "1,1,1": "blue", "2,1,0": "teal", "1,2,0": "navy", "2,2,0": "orange", "0,0,1": "white", "1,0,1": "cyan",
};
const BLOCK = HEIGHTS.flatMap((row, x) => row.flatMap((h, y) => Array.from({ length: h }, (_, z) => ({ x, y, z, tone: TONES[`${x},${y},${z}`] ?? "white" }))));

// Small cubes drifting round the block: where they sit, how big, their colour and how fast each turns.
const FLOATS: { left: string; top: string; size: number; tone: Tone; spin: number; bob: number; delay: number }[] = [
  { left: "14%", top: "18%", size: 58, tone: "blue", spin: 26, bob: 7, delay: 0 },
  { left: "78%", top: "14%", size: 50, tone: "orange", spin: 32, bob: 8, delay: -2 },
  { left: "84%", top: "60%", size: 64, tone: "navy", spin: 38, bob: 9, delay: -4 },
  { left: "10%", top: "66%", size: 54, tone: "orange", spin: 30, bob: 8, delay: -1 },
  { left: "64%", top: "84%", size: 40, tone: "cyan", spin: 24, bob: 6, delay: -3 },
  { left: "30%", top: "86%", size: 46, tone: "blue", spin: 34, bob: 7, delay: -5 },
  { left: "90%", top: "36%", size: 34, tone: "teal", spin: 22, bob: 6, delay: -2 },
  { left: "36%", top: "8%", size: 36, tone: "cyan", spin: 28, bob: 7, delay: -6 },
];

/**
 * The artwork beside every sign-in form: a block of Prolifics-coloured cubes turning slowly in space,
 * cubes drifting round it, and the Prolifics Events mark in front. Pure CSS; still for people who ask for less motion.
 */
export function CubeArt() {
  return (
    <div className="cubes" aria-hidden="true">
      {FLOATS.map((f, i) => (
        <div key={i} className="drift" style={{ left: f.left, top: f.top, animationDuration: `${f.bob}s`, animationDelay: `${f.delay}s` }}>
          <div className="spin" style={{ animationDuration: `${f.spin}s`, animationDelay: `${f.delay}s`, ["--s" as string]: `${f.size}px` }}>
            <Cube tone={f.tone} />
          </div>
        </div>
      ))}
      <div className="stage">
        <div className="block">
          {BLOCK.map((c) => <Cube key={`${c.x}-${c.y}-${c.z}`} tone={c.tone} at={[c.x, c.y, c.z]} />)}
        </div>
      </div>
      <div className="logo-card"><Brand size="lg" /></div>
    </div>
  );
}
