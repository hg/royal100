import { BiBot } from "react-icons/bi";
import { FaChess } from "react-icons/fa";
import { GiPerspectiveDiceSixFacesRandom } from "react-icons/gi";
import { IoIosPerson } from "react-icons/io";
import { LuTimer, LuTimerOff } from "react-icons/lu";
import { GameConfig, OpponentType } from "../../game/game";
import { moveTimePresets } from "../../game/types";
import type { StateSetter } from "../../types";
import { useLocale, useMessages } from "../../i18n";
import { TimeControl } from "./TimeControl";
import styles from "./index.module.css";

export type SideChoice = GameConfig["myColor"] | "random";

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  side: SideChoice;
  setSide: (side: SideChoice) => void;
}

const levels = Object.keys(moveTimePresets) as (keyof typeof moveTimePresets)[];

const totalRanges = [5, 10, 30, 60, 180, 360].map((minutes) => minutes * 60);
const plyRanges = [0, 5, 10, 15, 20, 30, 60];
const sides = ["white", "black", "random"] as const;
const modes = [
  [OpponentType.Computer, "computer", BiBot],
  [OpponentType.Human, "friend", IoIosPerson],
  [OpponentType.Auto, "auto", FaChess],
] as const;

export function Settings({ config, setConfig, side, setSide }: Props) {
  const { setup } = useMessages();
  const locale = useLocale();
  const playsComputer = config.opponent === OpponentType.Computer;
  const timed = config.totalTime > 0;
  const moveTime = config.plyTime ?? moveTimePresets.master;
  const customMoveTime = !levels.some((level) => moveTimePresets[level] === moveTime);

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

        <fieldset className={`field ${styles.fullWidth}`} aria-describedby="move-time-help">
          <legend>{config.opponent === OpponentType.Human ? setup.hintLevel : setup.engineLevel}</legend>
          <div className={styles.presets}>
            {levels.map((level) => {
              const seconds = moveTimePresets[level];
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={moveTime === seconds}
                  onClick={() => setConfig({ ...config, plyTime: seconds })}
                >
                  {setup.levels[level]} · {seconds.toLocaleString(locale)} {setup.seconds}
                </button>
              );
            })}
          </div>
          {customMoveTime && (
            <output>{setup.customMoveTime} · {moveTime.toLocaleString(locale, { maximumFractionDigits: 3 })} {setup.seconds}</output>
          )}
          <small id="move-time-help" className="muted">{setup.moveTimeHelp}</small>
        </fieldset>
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
                onChange={() => setConfig({ ...config, totalTime: 600 })}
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
              title={setup.timePerSide}
              value={config.totalTime}
              onChange={(totalTime) => setConfig({ ...config, totalTime })}
              ranges={totalRanges}
            />
            <TimeControl
              title={setup.increment}
              value={config.plyIncrement}
              onChange={(plyIncrement) => setConfig({ ...config, plyIncrement })}
              ranges={plyRanges}
            />
          </>
        )}
      </section>
    </div>
  );
}
