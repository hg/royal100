import { fens } from "../utils/consts.ts";
import { numCpus } from "../utils/system.ts";
import { Clock } from "./clock.ts";
import { Engine, offlineWorker } from "./engine.ts";
import { moveTimeToSlider, sliderToMoveTime } from "./types.ts";

// Relative search budgets, in nodes, based on the former preset times
// at a reference throughput of three million nodes per second.
const levelNodes = {
  beginner: 150_000,
  club: 600_000,
  master: 2_250_000,
  grandmaster: 6_000_000,
  champion: 12_000_000,
} as const;

export type ComputerLevel = keyof typeof levelNodes;
export const computerLevels = Object.keys(levelNodes) as ComputerLevel[];

// Fixed positions make the device measurement independent of the chosen
// starting position. Include developed pieces and open lines in the second run.
const positions = [
  fens.start,
  "r11skqtb1r/11p1pppppp/11n1111n11/55/pp1p111111/1111P11111/111P1P1111/11P1BQP111/PP1N1T1PPP/R11SK111NR w KQkq Ss - 0 11",
];

export async function calibrateMoveTime(level: ComputerLevel, signal: AbortSignal) {
  signal.throwIfAborted();
  const engine = new Engine({ used: false, white: new Clock(), black: new Clock() }, offlineWorker, numCpus());
  const abort = () => engine.quit();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await engine.newGame({});
    let nodes = 0;
    let milliseconds = 0;
    for (const position of positions) {
      const sample = await engine.measureSearch(position, 350);
      nodes += sample.nodes;
      milliseconds += sample.milliseconds;
    }
    const seconds = levelNodes[level] * milliseconds / nodes / 1000;
    return sliderToMoveTime(moveTimeToSlider(seconds));
  } finally {
    signal.removeEventListener("abort", abort);
    engine.quit();
  }
}
