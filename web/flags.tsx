import type { ReactNode } from "react";

const blue = "#1450b8";
const red = "#d3202a";
const yellow = "#ffc91f";
const white = "#ffffff";
const black = "#111111";

const block = (x: number, y: number, width: number, height: number, fill: string) => (
  <rect key={`${x}-${y}-${width}-${height}-${fill}`} x={x} y={y} width={width} height={height} fill={fill} />
);
const saltire = (color: string) => <path d="M0 0 60 60M60 0 0 60" stroke={color} strokeWidth="12" />;
const cross = (color: string) => <path d="M30 0V60M0 30H60" stroke={color} strokeWidth="12" />;
const all = (fill: string) => block(0, 0, 60, 60, fill);

const letters: Record<string, ReactNode> = {
  A: <>{block(0, 0, 30, 60, white)}<path d="M30 0H60L46 30 60 60H30z" fill={blue} /></>,
  B: <path d="M0 0H60L46 30 60 60H0z" fill={red} />,
  C: <>{all(blue)}{block(0, 12, 60, 36, white)}{block(0, 24, 60, 12, red)}</>,
  D: <>{all(yellow)}{block(0, 15, 60, 30, blue)}</>,
  E: <>{block(0, 0, 60, 30, blue)}{block(0, 30, 60, 30, red)}</>,
  F: <>{all(white)}<path d="M30 0 60 30 30 60 0 30z" fill={red} /></>,
  G: <>{[0, 1, 2, 3, 4, 5].map((stripe) => block(stripe * 10, 0, 10, 60, stripe % 2 ? blue : yellow))}</>,
  H: <>{block(0, 0, 30, 60, white)}{block(30, 0, 30, 60, red)}</>,
  I: <>{all(yellow)}<circle cx="30" cy="30" r="15" fill={black} /></>,
  J: <>{all(blue)}{block(0, 20, 60, 20, white)}</>,
  K: <>{block(0, 0, 30, 60, yellow)}{block(30, 0, 30, 60, blue)}</>,
  L: <>{all(yellow)}{block(30, 0, 30, 30, black)}{block(0, 30, 30, 30, black)}</>,
  M: <>{all(blue)}{saltire(white)}</>,
  N: <>{Array.from({ length: 16 }, (_, cell) => block((cell % 4) * 15, Math.floor(cell / 4) * 15, 15, 15, (cell + Math.floor(cell / 4)) % 2 ? white : blue))}</>,
  O: <>{all(yellow)}<path d="M0 0H60V60z" fill={red} /></>,
  P: <>{all(blue)}{block(20, 20, 20, 20, white)}</>,
  Q: all(yellow),
  R: <>{all(red)}{cross(yellow)}</>,
  S: <>{all(white)}{block(20, 20, 20, 20, blue)}</>,
  T: <>{block(0, 0, 20, 60, red)}{block(20, 0, 20, 60, white)}{block(40, 0, 20, 60, blue)}</>,
  U: <>{all(white)}{block(0, 0, 30, 30, red)}{block(30, 30, 30, 30, red)}</>,
  V: <>{all(white)}{saltire(red)}</>,
  W: <>{all(blue)}{block(10, 10, 40, 40, white)}{block(20, 20, 20, 20, red)}</>,
  X: <>{all(white)}{cross(blue)}</>,
  Y: <>{all(yellow)}<path d="M0 12 12 0M0 36 36 0M0 60 60 0M24 60 60 24M48 60 60 48" stroke={red} strokeWidth="8.5" /></>,
  Z: <><path d="M0 0H60L30 30z" fill={yellow} /><path d="M60 0V60L30 30z" fill={blue} /><path d="M60 60H0L30 30z" fill={red} /><path d="M0 60V0L30 30z" fill={black} /></>,
};

export function Flag({ letter, size }: { letter: string; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 60 60" aria-hidden="true" className="shrink-0">
      {letters[letter] ?? all(yellow)}
    </svg>
  );
}

export function Hoist({ name, size }: { name: string; size: number }) {
  const initials = name.toUpperCase().match(/[A-Z]/g)?.slice(0, 3) ?? ["Q"];
  return (
    <span className="flex">
      {initials.map((letter, index) => (
        <Flag key={index} letter={letter} size={size} />
      ))}
    </span>
  );
}
