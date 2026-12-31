import { BiBot } from "react-icons/bi";
import { FaChess } from "react-icons/fa";
import { GiPerspectiveDiceSixFacesRandom } from "react-icons/gi";
import { IoIosPerson } from "react-icons/io";
import { computerLevels } from "../../game/calibration";
import type { ComputerLevel } from "../../game/calibration";
import { GameConfig, OpponentType } from "../../game/game";
import { formatMoveTime, moveTimeOptions, moveTimeRange } from "../../game/types";
import type { StateSetter } from "../../types";
import { useLocale, useMessages } from "../../i18n";
import { TimeControl } from "./TimeControl";
import styles from "./index.module.css";

export type SideChoice = GameConfig["myColor"] | "random";
export type Calibration =
  | { status: "running" | "applied"; level: ComputerLevel }
  | { status: "failed" };

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  side: SideChoice;
  setSide: (side: SideChoice) => void;
  calibration?: Calibration;
  onCalibrate: (level: ComputerLevel) => void;
  onOpponentChange: (opponent: OpponentType) => void;
  onMoveTimeChange: (seconds: number) => void;
}

const totalRanges = [5, 10, 30, 60, 180, 360, 0].map((minutes) => minutes * 60);
const plyRanges = [0, 5, 10, 15, 20, 30, 60];
const sides = ["white", "black", "random"] as const;
const modes = [
  [OpponentType.Computer, "computer", BiBot],
  [OpponentType.Human, "friend", IoIosPerson],
  [OpponentType.Auto, "auto", FaChess],
] as const;

export function Settings({
  config, setConfig, side, setSide, calibration, onCalibrate, onOpponentChange, onMoveTimeChange,
}: Props) {
  const { setup } = useMessages();
  const locale = useLocale();
  const playsComputer = config.opponent === OpponentType.Computer;
  const timed = config.totalTime > 0;
  const moveTime = config.plyTime ?? moveTimeRange.default;
  const customMoveTime = moveTime !== moveTimeRange.unlimited &&
    !moveTimeOptions.some(option => option === moveTime);
  let calibrationMessage: string | undefined;
  switch (calibration?.status) {
    case "running":
      calibrationMessage = setup.calibratingLevel(setup.levels[calibration.level]);
      break;
    case "failed":
      calibrationMessage = setup.calibrationFailed;
      break;
  }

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
                  onChange={() => onOpponentChange(opponent)}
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

        <div className={`field ${styles.fullWidth}`}>
          <label htmlFor="move-time">{setup.moveTimeLabel}</label>
          <select
            id="move-time"
            value={String(moveTime)}
            aria-describedby="move-time-help"
            onChange={(event) => onMoveTimeChange(Number(event.currentTarget.value))}
          >
            {customMoveTime && (
              <option value={String(moveTime)}>
                {formatMoveTime(moveTime, setup, locale)} ({setup.calibrated})
              </option>
            )}
            {moveTimeOptions.map(seconds => (
              <option key={seconds} value={String(seconds)}>
                {formatMoveTime(seconds, setup, locale)}
              </option>
            ))}
            <option value={String(moveTimeRange.unlimited)}>{setup.unlimited}</option>
          </select>
          <small id="move-time-help" className="muted">{setup.moveTimeHelp}</small>
          {config.opponent !== OpponentType.Human && (
            <div role="group" aria-label={setup.levelPresets}>
              <div className={styles.presets}>
                {computerLevels.map(level => (
                  <button
                    key={level}
                    type="button"
                    aria-pressed={calibration?.status === "applied" && calibration.level === level}
                    onClick={() => onCalibrate(level)}
                  >
                    {setup.levels[level]}
                  </button>
                ))}
              </div>
              <small role="status" className={calibration?.status === "failed" ? "field-error" : "muted"}>
                {calibrationMessage}
              </small>
            </div>
          )}
        </div>
      </section>

      <section className={styles.setupSection} aria-labelledby="setup-clocks">
        <h3 id="setup-clocks">{setup.clocks}</h3>
        <TimeControl
          title={setup.timePerSide}
          value={config.totalTime}
          onChange={(totalTime) => setConfig(current => ({ ...current, totalTime }))}
          ranges={totalRanges}
          zeroLabel={setup.unlimited}
        />
        {timed && (
          <TimeControl
            title={setup.increment}
            value={config.plyIncrement}
            onChange={(plyIncrement) => setConfig(current => ({ ...current, plyIncrement }))}
            ranges={plyRanges}
            zeroLabel={setup.noIncrement}
          />
        )}
      </section>
    </div>
  );
}
