import { useEffect, useRef } from "react";
import { FiCopy } from "react-icons/fi";
import type { Color, Role } from "chessgroundx/types";
import type { Move } from "../../../game/game";
import { notify } from "../../../utils/notices";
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
    notify(`Нотация хода №${number} скопирована в буфер обмена`, { kind: "success" });
  } catch {
    notify("Не удалось скопировать позицию.", { kind: "error" });
  }
}

interface MoveProps {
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

function TableRow({ move, number, current, onSelect }: MoveProps) {
  const ref = useScrollToMove<HTMLTableRowElement>(current);

  return (
    <tr ref={ref} aria-current={current || undefined} className={moveClass(move, current)}>
      <td>
        {onSelect ? (
          <button type="button" title={`Вернуться к ходу №${number}`} onClick={onSelect}>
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
          aria-label={`Скопировать FEN хода №${number}`}
          title="Скопировать позицию (FEN)"
          onClick={() => copyFen(number, move.fen)}
        >
          <FiCopy aria-hidden="true" />
        </button>
      </td>
    </tr>
  );
}

function CompactMove({ move, number, current, onSelect }: MoveProps) {
  const ref = useScrollToMove<HTMLLIElement>(current);
  const coordinates = `${formatMove(move.from)}–${formatMove(move.to)}`;
  const content = (
    <>
      <MovePiece role={move.piece.role} color={move.color} />
      {coordinates}
      {move.captured && <MovePiece role={move.captured.role} color={move.captured.color} />}
    </>
  );
  return (
    <li ref={ref} aria-current={current || undefined} className={moveClass(move, current)}>
      {onSelect ? (
        <button type="button" title={`Вернуться к ходу №${number}`} onClick={onSelect}>{content}</button>
      ) : (
        <span className={styles.coordinates}>{content}</span>
      )}
    </li>
  );
}

export function MoveHistory({ moves, canMove, setMove, current, detailed }: Props) {
  if (!moves.length) {
    return <p className={styles.empty}>Ходов пока нет</p>;
  }

  const MoveEntry = detailed ? TableRow : CompactMove;
  const entries = moves.map((move, index) => (
    <MoveEntry
      key={index}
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
              <th scope="col" title="Номер полухода">№</th>
              <th scope="col" abbr="Фигура">Фиг.</th>
              <th scope="col">Из</th>
              <th scope="col">В</th>
              <th scope="col" abbr="Взятие">Вз.</th>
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
