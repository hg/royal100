// Frozen against afb972828eebe399f8d187b5c78337160f84ea77. Keep the
// halfmove clock and replay context: a bare capture FEN loses the decision.
export const start = "rnbskqtbnr/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/RNBSKQTBNR w KQkq Ss - 0 1";
const lap = ["e4i4","i2h1","i4e4","h1i2"];
export const live = [
  [start, []],
  [start, ["e2e5","e9e6","b1c3","i10h8"]],
  ["r11skqtb1r/11p1pppppp/11n1111n11/1111111111/pp1p111111/1111P11111/111P1P1111/11P1BQP111/PP1N1T1PPP/R11SK111NR w KQkq Ss d8d6 0 11", []],
  ["1r8/2k3p2p/2t7/3r1n1p2/pp3P4/3P2P1P1/1QP1q5/7N2/P6PK1/1R3T3R b - - - 0 33", [...lap,...lap,"e4i4","i2h1"]],
  ["9k/s9/9q/55/55/55/55/55/9R/3K4R1 w - s - 0 1", ["j2j8"]],
];
// The pending coronation has only five pieces after the capture and
// prepares trade tables. Keep it for replay, outside the throughput run.
export const throughput = live.slice(0,4);
export const endings = [
  ["55/55/4r3k1/55/55/55/5K4/55/55/55 w - - - 64 124", "mate -18"],
  ["55/55/8k1/6KN2/55/55/2B7/55/55/55 w - - - 37 104", "mate 32"],
];
