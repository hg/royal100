import { GameConfig, UndoMove } from "../../game/game";
import type { StateSetter } from "../../types";
import { DurationInput } from "./TimeControl";
import styles from "./index.module.css";

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  invalidFen: boolean;
}

const undoOptions = [
  [UndoMove.None, "Без отмены"],
  [UndoMove.Single, "Только последний ход"],
  [UndoMove.Full, "Свободный ход по истории"],
] as const;

export function AdvancedSettings({ config, setConfig, invalidFen }: Props) {
  return (
    <div className={styles.advancedFields}>
      <div className="field">
        <label htmlFor="undo">Отмена ходов</label>
        <select
          id="undo"
          value={config.undo}
          onChange={(event) => setConfig({ ...config, undo: event.currentTarget.value as UndoMove })}
        >
          {undoOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>

      <div className="field">
        <label htmlFor="ply-time">Время на один ход компьютера</label>
        <DurationInput
          id="ply-time"
          value={config.plyTime}
          onChange={(plyTime) => setConfig({ ...config, plyTime })}
        />
        <small className="muted">Ноль или пустое поле — без ограничения.</small>
      </div>

      <div className={`field ${styles.fen}`}>
        <label htmlFor="fen">Начальная позиция (FEN)</label>
        <input
          id="fen"
          type="text"
          placeholder="Стандартная позиция"
          autoComplete="off"
          spellCheck={false}
          value={config.fen ?? ""}
          aria-invalid={invalidFen || undefined}
          aria-describedby={invalidFen ? "fen-error" : undefined}
          onChange={(event) => setConfig({ ...config, fen: event.currentTarget.value })}
        />
        {invalidFen && <small className="field-error" id="fen-error">Проверьте запись позиции.</small>}
      </div>

      <label className={`check-label ${styles.fen}`}>
        <input
          type="checkbox"
          checked={config.showAnalysis}
          onChange={(event) => setConfig({ ...config, showAnalysis: event.currentTarget.checked })}
        />
        Показывать оценку перевеса противника
      </label>
    </div>
  );
}
