import { useState } from "react";
import { BiBot } from "react-icons/bi";
import { FaChess } from "react-icons/fa";
import { GiPerspectiveDiceSixFacesRandom } from "react-icons/gi";
import { IoIosPerson } from "react-icons/io";
import { LuTimer, LuTimerOff } from "react-icons/lu";
import { GameConfig, OpponentType } from "../../game/game";
import type { StateSetter } from "../../types";
import { depth } from "../../utils/consts";
import { useMessages } from "../../i18n";
import { TimeControl } from "./TimeControl";
import styles from "./index.module.css";

export type SideChoice = GameConfig["myColor"] | "random";

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  side: SideChoice;
  setSide: (side: SideChoice) => void;
}

const levels = [
  [depth.champion, "champion"],
  [depth.grandmaster, "grandmaster"],
  [depth.master, "master"],
  [depth.amateur, "amateur"],
  [depth.min, "beginner"],
] as const;

const totalRanges = [5, 10, 15, 30, 60, 180].map((minutes) => minutes * 60);
const plyRanges = [0, 5, 10, 15, 20, 30, 60];
const sides = ["white", "black", "random"] as const;
const modes = [
  [OpponentType.Computer, "computer", BiBot],
  [OpponentType.Human, "friend", IoIosPerson],
  [OpponentType.Auto, "auto", FaChess],
] as const;

export function Settings({ config, setConfig, side, setSide }: Props) {
  const { setup } = useMessages();
  const playsComputer = config.opponent === OpponentType.Computer;
  const timed = config.totalTime > 0;
  const [totalTime, setTotalTime] = useState<number | undefined>(config.totalTime);
  const unlimitedDepth = config.depth > depth.max;
  const level = setup.levels[levels.find(([minimum]) => config.depth >= minimum)?.[1] ?? "beginner"];

  return (
    <div className={styles.setupGrid}>
      <section className={styles.setupSection} aria-labelledby="setup-players">
        <h3 id="setup-players">{setup.players}</h3>
        <fieldset className={styles.fullWidth}>
          <legend>{setup.gameMode}</legend>
          <div className={styles.choices}>
            {modes.map(([opponent, label, Icon]) => (
              <label className="choice" key={opponent}>
                <input
                  type="radio"
                  name="opponent"
                  checked={config.opponent === opponent}
                  onChange={() => setConfig({ ...config, opponent })}
                />
                <Icon aria-hidden="true" /> {setup[label]}
              </label>
            ))}
          </div>
        </fieldset>

        {playsComputer && (
          <fieldset>
            <legend>{setup.playAs}</legend>
            <div className={`${styles.choices} board-wrap default`}>
              {sides.map((value) => (
                <label className="choice" key={value}>
                  <input
                    type="radio"
                    name="side"
                    checked={side === value}
                    onChange={() => setSide(value)}
                  />
                  {value === "random" ? (
                    <GiPerspectiveDiceSixFacesRandom aria-hidden="true" />
                  ) : (
                    <span className={`piece-preview q-piece ${value}`} aria-hidden="true" />
                  )}
                  {setup.sides[value]}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        <div className={playsComputer ? "field" : `field ${styles.fullWidth}`}>
          <div className={styles.rangeLabel}>
            <label htmlFor="depth">
              {config.opponent === OpponentType.Human ? setup.hintLevel : setup.engineLevel}
            </label>
            <output htmlFor="depth">
              {unlimitedDepth ? setup.unlimitedDepth : `${config.depth} · ${level}`}
            </output>
          </div>
          <input
            id="depth"
            type="range"
            list="depth-levels"
            min={depth.min}
            max={depth.max + 1}
            value={config.depth}
            aria-valuetext={unlimitedDepth ? setup.unlimitedDepth : `${config.depth}, ${level}`}
            onChange={(event) => setConfig({ ...config, depth: event.currentTarget.valueAsNumber })}
          />
          <datalist id="depth-levels">
            {[depth.novice, depth.amateur, depth.master, depth.grandmaster, depth.champion, depth.max + 1]
              .map((value) => <option key={value} value={value} />)}
          </datalist>
          {unlimitedDepth && (
            <p className="muted">{setup.unlimitedDepthHelp}</p>
          )}
        </div>
      </section>

      <section className={styles.setupSection} aria-labelledby="setup-clocks">
        <h3 id="setup-clocks">{setup.clocks}</h3>
        <fieldset className={styles.fullWidth}>
          <legend>{setup.timeControl}</legend>
          <div className={styles.choices}>
            <label className="choice">
              <input
                type="radio"
                name="timing"
                checked={timed}
                onChange={() => {
                  setTotalTime(600);
                  setConfig({ ...config, totalTime: 600 });
                }}
              />
              <LuTimer aria-hidden="true" /> {setup.timed}
            </label>
            <label className="choice">
              <input
                type="radio"
                name="timing"
                checked={!timed}
                onChange={() => setConfig({ ...config, totalTime: 0 })}
              />
              <LuTimerOff aria-hidden="true" /> {setup.untimed}
            </label>
          </div>
        </fieldset>

        {timed && (
          <>
            <TimeControl
              id="total-time"
              title={setup.timePerSide}
              value={totalTime}
              required
              onChange={(totalTime) => {
                setTotalTime(totalTime);
                if (totalTime) setConfig({ ...config, totalTime });
              }}
              ranges={totalRanges}
            />
            <TimeControl
              id="ply-increment"
              title={setup.increment}
              value={config.plyIncrement}
              onChange={(plyIncrement) => setConfig({ ...config, plyIncrement: plyIncrement ?? 0 })}
              ranges={plyRanges}
            />
          </>
        )}
      </section>
    </div>
  );
}
