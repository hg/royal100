import { useEffect, useRef } from "react";
import { FiCopy } from "react-icons/fi";
import type { Color, Role } from "chessgroundx/types";
import type { Move } from "../../../game/game";
import { notify } from "../../../utils/notices";
import { useMessages } from "../../../i18n";
import type { Messages } from "../../../i18n/en";
import { formatMove } from "./util";
import styles from "./index.module.css";

interface Props {
  detailed: boolean;
  current?: number;
  moves: readonly Move[];
  canMove: (moveNumber: number) => boolean;
  setMove: (moveNumber: number) => void;
}

async function copyFen(number: number, fen: string) {
  try {
    await navigator.clipboard.writeText(fen);
    notify(({ history }) => history.copiedFen(number), { kind: "success" });
  } catch {
    notify(({ history }) => history.copyFailed, { kind: "error" });
  }
}

interface MoveProps {
  history: Messages["history"];
  move: Move;
  number: number;
  current: boolean;
  onSelect?: () => void;
}

function useScrollToMove<T extends HTMLElement>(current: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!current || !ref.current) return;
    const scroller = ref.current.closest(`.${styles.scroll}`);
    if (!scroller) return;

    const move = ref.current.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    if (move.top < viewport.top) {
      scroller.scrollTop += move.top - viewport.top;
    } else if (move.bottom > viewport.bottom) {
      scroller.scrollTop += move.bottom - viewport.bottom;
    }
  }, [current]);
  return ref;
}

const MovePiece = ({ role, color }: { role: Role; color: Color }) => (
  <span className={`${role} ${color} ${styles.piece}`} aria-hidden="true" />
);

function moveClass(move: Move, current: boolean) {
  return `${current ? styles.current : ""} ${move.mate ? styles.mate : move.check ? styles.check : ""}`;
}

function TableRow({ history, move, number, current, onSelect }: MoveProps) {
  const ref = useScrollToMove<HTMLTableRowElement>(current);

  return (
    <tr ref={ref} aria-current={current || undefined} className={moveClass(move, current)}>
      <td>
        {onSelect ? (
          <button type="button" title={history.goToMove(number)} onClick={onSelect}>
            {number}
          </button>
        ) : number}
      </td>
      <td><MovePiece role={move.piece.role} color={move.color} /></td>
      <td>{formatMove(move.from)}</td>
      <td>{formatMove(move.to)}</td>
      <td>
        {move.captured ? <MovePiece role={move.captured.role} color={move.captured.color} /> : "—"}
      </td>
      <td>
        <button
          type="button"
          aria-label={history.copyMoveFen(number)}
          title={history.copyFen}
          onClick={() => copyFen(number, move.fen)}
        >
          <FiCopy aria-hidden="true" />
        </button>
      </td>
    </tr>
  );
}

function CompactMove({ history, move, number, current, onSelect }: MoveProps) {
  const {online}=useMessages();
  const ref = useScrollToMove<HTMLLIElement>(current);
  const coordinates = `${formatMove(move.from)}–${formatMove(move.to)}`;
  const content = (
    <>
      <MovePiece role={move.piece.role} color={move.color} />
      {coordinates}
      {move.captured && <MovePiece role={move.captured.role} color={move.captured.color} />}
      {move.decision && <small>{online.decision[move.decision]}</small>}
    </>
  );
  return (
    <li ref={ref} aria-current={current || undefined} className={moveClass(move, current)}>
      {onSelect ? (
        <button type="button" title={history.goToMove(number)} onClick={onSelect}>{content}</button>
      ) : (
        <span className={styles.coordinates}>{content}</span>
      )}
    </li>
  );
}

export function MoveHistory({ moves, canMove, setMove, current, detailed }: Props) {
  const { history } = useMessages();
  if (!moves.length) {
    return <p className={styles.empty}>{history.empty}</p>;
  }

  const MoveEntry = detailed ? TableRow : CompactMove;
  const entries = moves.map((move, index) => (
    <MoveEntry
      key={index}
      history={history}
      move={move}
      number={index + 1}
      current={index === (current ?? moves.length - 1)}
      onSelect={canMove(index) ? () => setMove(index) : undefined}
    />
  ));

  return (
    <div className={styles.scroll}>
      {detailed ? (
        <table className={styles.historyTable}>
          <thead>
            <tr>
              <th scope="col" title={history.number}>{history.numberAbbr}</th>
              <th scope="col" abbr={history.piece}>{history.pieceAbbr}</th>
              <th scope="col">{history.from}</th>
              <th scope="col">{history.to}</th>
              <th scope="col" abbr={history.capture}>{history.captureAbbr}</th>
              <th scope="col">FEN</th>
            </tr>
          </thead>
          <tbody>{entries}</tbody>
        </table>
      ) : (
        <ol className={styles.compactMoves}>{entries}</ol>
      )}
    </div>
  );
}
