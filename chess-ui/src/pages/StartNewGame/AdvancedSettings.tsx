import { GameConfig, OpponentType, UndoMove } from "../../game/game";
import type { StateSetter } from "../../types";
import { useMessages } from "../../i18n";
import { DurationInput } from "./TimeControl";
import styles from "./index.module.css";

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  invalidFen: boolean;
}

const undoOptions = [
  [UndoMove.None, "noUndo"],
  [UndoMove.Single, "undoLast"],
  [UndoMove.Full, "undoFull"],
] as const;

export function AdvancedSettings({ config, setConfig, invalidFen }: Props) {
  const { setup } = useMessages();
  const isAuto = config.opponent === OpponentType.Auto;
  return (
    <div className={styles.advancedFields}>
      {!isAuto && (
        <div className="field">
          <label htmlFor="undo">{setup.undoMoves}</label>
          <select
            id="undo"
            value={config.undo}
            onChange={(event) => setConfig({ ...config, undo: event.currentTarget.value as UndoMove })}
          >
            {undoOptions.map(([value, label]) => <option key={value} value={value}>{setup[label]}</option>)}
          </select>
        </div>
      )}

      <div className="field">
        <label htmlFor="ply-time">{setup.engineMoveTime}</label>
        <DurationInput
          id="ply-time"
          value={config.plyTime}
          onChange={(plyTime) => setConfig({ ...config, plyTime })}
        />
        <small className="muted">{setup.engineMoveTimeHelp}</small>
      </div>

      <div className={`field ${styles.fen}`}>
        <label htmlFor="fen">{setup.startingPosition}</label>
        <input
          id="fen"
          type="text"
          placeholder={setup.defaultPosition}
          autoComplete="off"
          spellCheck={false}
          value={config.fen ?? ""}
          aria-invalid={invalidFen || undefined}
          aria-describedby={invalidFen ? "fen-error" : undefined}
          onChange={(event) => setConfig({ ...config, fen: event.currentTarget.value })}
        />
        {invalidFen && <small className="field-error" id="fen-error">{setup.invalidFen}</small>}
      </div>

      <label className={`check-label ${styles.fen}`}>
        <input
          type="checkbox"
          checked={config.showAnalysis}
          onChange={(event) => setConfig({ ...config, showAnalysis: event.currentTarget.checked })}
        />
        {isAuto ? setup.showEngineEvaluation : setup.showAnalysis}
      </label>
    </div>
  );
}
