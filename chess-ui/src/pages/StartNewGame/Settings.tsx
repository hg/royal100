import { useState } from "react";
import { BiBot } from "react-icons/bi";
import { GiPerspectiveDiceSixFacesRandom } from "react-icons/gi";
import { IoIosPerson } from "react-icons/io";
import { GameConfig, OpponentType } from "../../game/game";
import type { StateSetter } from "../../types";
import { depth } from "../../utils/consts";
import { TimeControl } from "./TimeControl";
import type { TimeRange } from "./TimeControl";
import styles from "./index.module.css";

export type SideChoice = GameConfig["myColor"] | "random";

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  side: SideChoice;
  setSide: (side: SideChoice) => void;
}

const levels = [
  [depth.champion, "чемпион"],
  [depth.grandmaster, "гроссмейстер"],
  [depth.master, "мастер"],
  [depth.amateur, "любитель"],
  [depth.min, "новичок"],
] as const;

const totalRanges: TimeRange[] = [
  { seconds: 5 * 60, title: "5 мин" },
  { seconds: 10 * 60, title: "10 мин" },
  { seconds: 15 * 60, title: "15 мин" },
  { seconds: 30 * 60, title: "30 мин" },
  { seconds: 60 * 60, title: "1 ч" },
  { seconds: 180 * 60, title: "3 ч" },
];

const plyRanges: TimeRange[] = [
  { seconds: 0, title: "Нет" },
  { seconds: 5, title: "5 с" },
  { seconds: 10, title: "10 с" },
  { seconds: 15, title: "15 с" },
  { seconds: 20, title: "20 с" },
  { seconds: 30, title: "30 с" },
  { seconds: 60, title: "1 мин" },
];

const sides = [
  ["white", "Белыми"],
  ["black", "Чёрными"],
  ["random", "Случайными"],
] as const;

export function Settings({ config, setConfig, side, setSide }: Props) {
  const computer = config.opponent === OpponentType.Computer;
  const timed = config.totalTime > 0;
  const [totalTime, setTotalTime] = useState<number | undefined>(config.totalTime);
  const unlimitedDepth = config.depth > depth.max;
  const level = levels.find(([minimum]) => config.depth >= minimum)?.[1];

  return (
    <div className={styles.setupGrid}>
      <section className={styles.setupCard} aria-label="Игроки">
        <fieldset>
          <legend>Противник</legend>
          <div className={styles.choices}>
            <label className="choice">
              <input
                type="radio"
                name="opponent"
                checked={computer}
                onChange={() => setConfig({ ...config, opponent: OpponentType.Computer })}
              />
              <BiBot aria-hidden="true" /> Компьютер
            </label>
            <label className="choice">
              <input
                type="radio"
                name="opponent"
                checked={!computer}
                onChange={() => setConfig({ ...config, opponent: OpponentType.Human })}
              />
              <IoIosPerson aria-hidden="true" /> Друг
            </label>
          </div>
        </fieldset>

        {computer && (
          <fieldset>
            <legend>Играть</legend>
            <div className={`${styles.choices} board-wrap default`}>
              {sides.map(([value, label]) => (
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
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        <div className="field">
          <div className={styles.rangeLabel}>
            <label htmlFor="depth">Уровень {computer ? "игры" : "подсказок"}</label>
            <output htmlFor="depth">
              {unlimitedDepth ? "Без ограничения" : `${config.depth} · ${level}`}
            </output>
          </div>
          <input
            id="depth"
            type="range"
            list="depth-levels"
            min={depth.min}
            max={depth.max + 1}
            value={config.depth}
            aria-valuetext={unlimitedDepth ? "Без ограничения" : `${config.depth}, ${level}`}
            onChange={(event) => setConfig({ ...config, depth: event.currentTarget.valueAsNumber })}
          />
          <datalist id="depth-levels">
            {[depth.novice, depth.amateur, depth.master, depth.grandmaster, depth.champion, depth.max + 1]
              .map((value) => <option key={value} value={value} />)}
          </datalist>
          {unlimitedDepth && (
            <p className="muted">Глубина поиска ходов ограничена только временем.</p>
          )}
        </div>
      </section>

      <section className={styles.setupCard} aria-label="Часы">
        <fieldset>
          <legend>Контроль времени</legend>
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
              По часам
            </label>
            <label className="choice">
              <input
                type="radio"
                name="timing"
                checked={!timed}
                onChange={() => setConfig({ ...config, totalTime: 0 })}
              />
              Без ограничений
            </label>
          </div>
        </fieldset>

        {timed && (
          <>
            <TimeControl
              id="total-time"
              title="Время на сторону"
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
              title="Добавление времени после хода"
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
