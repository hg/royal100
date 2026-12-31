import { useEffect, useReducer, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { FiDownload, FiEye, FiInfo, FiPlay, FiTrash2, FiUpload } from "react-icons/fi";
import { OpponentType, StateType } from "../../game/game";
import {
  createSavedGameWriter, deleteSavedGame, hasPersistentGameStorage,
  listSavedGames, readSavedGame, requestGameStoragePersistence, subscribeToSavedGames,
} from "../../game/savedGames";
import type { SavedGame } from "../../game/savedGames";
import { parseState, recoverCoronationTimeout } from "../../game/state";
import type { SerializedClocks, SerializedState } from "../../game/state";
import { useLocale, useMessages } from "../../i18n";
import type { Messages } from "../../i18n/en";
import { confirmDialog } from "../../utils/dialogs";
import { saveFile } from "../../utils/file";
import { notify } from "../../utils/notices";
import { formatTime } from "../../utils/time";
import { formatGameResult } from "../ChessBoard/format";
import styles from "./index.module.css";

const modes = {
  [OpponentType.Computer]: "computer",
  [OpponentType.Human]: "friend",
  [OpponentType.Auto]: "auto",
} as const;

function formatSideTime(clock: SerializedClocks[keyof SerializedClocks]) {
  return `${formatTime(clock.remaining)} / ${formatTime(clock.total)}`;
}

interface Props {
  onLoadGame: (state: SerializedState) => void;
}

interface RowProps extends Props {
  game: SavedGame;
  dateFormat: Intl.DateTimeFormat;
  onChange: () => void;
}

function SavedGameRow({ game, dateFormat, onLoadGame, onChange }: RowProps) {
  const messages = useMessages();
  const { board, history, save, setup } = messages;
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const playing = game.result.state === StateType.Playing;
  const openTitle = playing ? save.continueGame : save.review;
  const OpenIcon = playing ? FiPlay : FiEye;
  const { message, reason } = formatGameResult(game.result, messages);
  const status = message || (playing ? save.unfinished : board.paused);
  const shortStatus = game.result.state === StateType.Win ? board.side[game.result.side] : status;
  const mode = setup[modes[game.config.opponent]];
  const date = new Date(game.updatedAt);

  async function run(action: () => Promise<void>, errorMessage: (messages: Messages) => string) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      console.error(error);
      notify(errorMessage, { kind: "error" });
      onChange();
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={styles.savedGame}>
      <div className={styles.savedGameRow}>
        <div>
          <h3>{game.fileName ?? mode}</h3>
          <p className="muted">
            <time dateTime={date.toISOString()}>{dateFormat.format(date)}</time> · {shortStatus}
          </p>
        </div>
        <div className={styles.saveActions}>
          <button
            type="button"
            className="icon-button"
            title={save.details}
            aria-label={save.details}
            aria-expanded={details}
            aria-controls={`details-${game.id}`}
            onClick={() => setDetails(!details)}
          >
            <FiInfo aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button"
            title={openTitle}
            aria-label={openTitle}
            disabled={busy}
            onClick={() => void run(async () => onLoadGame(await readSavedGame(game.id)), ({ save }) => save.loadFailed)}
          >
            <OpenIcon aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button"
            title={save.export}
            aria-label={save.export}
            disabled={busy}
            onClick={() => void run(async () => {
              saveFile(JSON.stringify(await readSavedGame(game.id)), date, game.fileName);
            }, ({ save }) => save.exportFailed)}
          >
            <FiDownload aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button"
            title={save.delete}
            aria-label={save.delete}
            disabled={busy}
            onClick={() => void run(async () => {
              if (await confirmDialog(save.deleteTitle, <p>{save.deletePrompt}</p>)) {
                await deleteSavedGame(game.id);
              }
            }, ({ save }) => save.deleteFailed)}
          >
            <FiTrash2 aria-hidden="true" />
          </button>
        </div>
      </div>
      <div id={`details-${game.id}`} hidden={!details}>
        {details && (
          <dl className={styles.saveSummary}>
            <div><dt>{save.result}</dt><dd>{reason ? `${status}: ${reason}` : status}</dd></div>
            <div><dt>{history.count}</dt><dd>{game.moveCount}</dd></div>
            <div><dt>{setup.gameMode}</dt><dd>{mode}</dd></div>
            <div><dt>{save.createdAt}</dt><dd>{dateFormat.format(game.createdAt)}</dd></div>
            {game.config.totalTime > 0 && (
              <>
                <div><dt>{save.whiteTime}</dt><dd>{formatSideTime(game.clocks.white)}</dd></div>
                <div><dt>{save.blackTime}</dt><dd>{formatSideTime(game.clocks.black)}</dd></div>
              </>
            )}
          </dl>
        )}
      </div>
    </li>
  );
}

export function SavedGames({ onLoadGame }: Props) {
  const { save, loading } = useMessages();
  const locale = useLocale();
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const [games, setGames] = useState<SavedGame[] | null>();
  const [persistent, setPersistent] = useState<boolean>();
  const [importing, setImporting] = useState(false);
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const unsubscribe = subscribeToSavedGames(refresh);
    function onVisibilityChange() {
      if (document.visibilityState === "visible") refresh();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void listSavedGames().then(
      (games) => { if (active) setGames(games); },
      (error) => {
        console.error(error);
        if (active) setGames(null);
      }
    );
    void hasPersistentGameStorage().then((persistent) => {
      if (active) setPersistent(persistent);
    });
    return () => { active = false; };
  }, [revision]);

  async function importGame(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || importing) return;
    if (!/\.royal100$/i.test(file.name)) {
      notify(({ save }) => save.invalidFileType, { kind: "error" });
      return;
    }

    setImporting(true);
    try {
      const state = parseState(await file.text());
      if (!state) {
        notify(({ save }) => save.loadFailed, { kind: "error" });
        return;
      }

      const recovered = recoverCoronationTimeout(state);
      void requestGameStoragePersistence().then(setPersistent);
      try {
        await createSavedGameWriter(file.name)(recovered ?? state);
      } catch (error) {
        console.error(error);
        notify(({ save }) => save.writeFailed, { kind: "error" });
        return;
      }
      if (recovered) {
        notify(({ save }) => save.recovered, {
          description: ({ save }) => save.recoveredDetails,
        });
      }
    } catch (error) {
      console.error(error);
      notify(({ save }) => save.loadFailed, { kind: "error" });
    } finally {
      setImporting(false);
    }
  }

  return (
    <section className={`${styles.sheet} ${styles.savedGames}`} aria-labelledby="saved-games-title">
      <header className={styles.sheetHeader}>
        <h2 id="saved-games-title">{save.title}</h2>
        <input ref={fileRef} type="file" accept=".royal100" hidden onChange={importGame} />
        <button type="button" disabled={importing} onClick={() => fileRef.current?.click()}>
          <FiUpload aria-hidden="true" /> {save.import}
        </button>
      </header>

      {games === undefined && <p className="muted" role="status">{loading}</p>}
      {games === null && <p className="notice error" role="alert">{save.listFailed}</p>}
      {games?.length === 0 && <p className="muted">{save.empty}</p>}
      {games && games.length > 0 && (
        <>
          {persistent === false && <p className="muted">{save.storageUnprotected}</p>}
          <ul className={styles.saveList}>
            {games.map((game) => (
              <SavedGameRow key={game.id} game={game} dateFormat={dateFormat} onLoadGame={onLoadGame} onChange={refresh} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
