import { GameConfig, OpponentType, UndoMove } from "../../game/game";
import { moveTimeRange } from "../../game/types";
import type { StateSetter } from "../../types";
import { useMessages } from "../../i18n";
import styles from "./index.module.css";

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  invalidFen: boolean;
  onMoveTimeChange: (seconds: number | undefined) => void;
}

const undoOptions = [
  [UndoMove.None, "noUndo"],
  [UndoMove.Single, "undoLast"],
  [UndoMove.Full, "undoFull"],
] as const;

export function AdvancedSettings({ config, setConfig, invalidFen, onMoveTimeChange }: Props) {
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
            onChange={(event) => {
              const undo = event.currentTarget.value as UndoMove;
              setConfig(current => ({ ...current, undo }));
            }}
          >
            {undoOptions.map(([value, label]) => <option key={value} value={value}>{setup[label]}</option>)}
          </select>
        </div>
      )}

      <div className="field">
        <label htmlFor="ply-time">{setup.engineMoveTime}</label>
        <input
          id="ply-time"
          type="number"
          min={moveTimeRange.min}
          max={24 * 60 * 60 - 1}
          step={0.001}
          value={config.plyTime ?? ""}
          aria-describedby="custom-move-time-help"
          onChange={(event) => {
            const { value, valueAsNumber } = event.currentTarget;
            onMoveTimeChange(value ? valueAsNumber : undefined);
          }}
        />
        <small id="custom-move-time-help" className="muted">{setup.engineMoveTimeHelp}</small>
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
          onChange={(event) => {
            const fen = event.currentTarget.value;
            setConfig(current => ({ ...current, fen }));
          }}
        />
        {invalidFen && <small className="field-error" id="fen-error">{setup.invalidFen}</small>}
      </div>

      <label className={`check-label ${styles.fen}`}>
        <input
          type="checkbox"
          checked={config.showAnalysis}
          onChange={(event) => {
            const showAnalysis = event.currentTarget.checked;
            setConfig(current => ({ ...current, showAnalysis }));
          }}
        />
        {isAuto ? setup.showEngineEvaluation : setup.showAnalysis}
      </label>
    </div>
  );
}
