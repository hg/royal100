import { read } from "chessgroundx/fen.js";
import { key2pos } from "chessgroundx/util.js";
import { FaChessKnight } from "react-icons/fa";
import { FiArrowRight, FiClock, FiMonitor } from "react-icons/fi";
import { LanguageSelector } from "../../components/LanguageSelector";
import { SourceFooter } from "../../components/SourceFooter";
import { useMessages } from "../../i18n";
import type { Connection } from "../../online/connection";
import type { Listing } from "../../online/protocol";
import { boardDimensions } from "../../utils/consts";
import css from "./index.module.css";

type State = ReturnType<Connection["get"]>;

// Decorative opening position. No engine or interactive board on the home page.
const opening = read(
  "r1bskqtb1r/pppp2pppp/2n4n2/4pp4/55/55/4PP4/2N4N2/PPPP2PPPP/R1BSKQTB1R",
  boardDimensions,
);
const illustration = (
  <div className={`${css.board} board-wrap merida`} aria-hidden="true">
    {[...opening.pieces].map(([key, piece]) => {
      const [file, rank] = key2pos(key);
      return <span key={key} className={`${piece.role} ${piece.color}`}
        style={{ gridColumn: file + 1, gridRow: 10 - rank }} />;
    })}
  </div>
);

function GameLink({ game, alias }: { game: Listing; alias?: string }) {
  const { home, online, board } = useMessages();
  const { white, black, creator, guest, settings, status, turn } = game;
  const mine = alias && (alias === creator || alias === guest);
  const playing = status === "playing";
  const label = playing
    ? game[turn] === alias ? online.yourMove : board.turn[turn]
    : online.status[status];
  return (
    <li>
      <a className={css.game} href={`/game/${game.id}`}>
        <strong>
          {white || creator} <small>{home.versus}</small> {black || guest || settings.opponent || online.anyone}
        </strong>
        <span className={css.time}>
          <FiClock aria-hidden="true" />
          {settings.preset === "correspondence" ? online.correspondence : settings.preset}
          {settings.variant === "960" && " · Royal 960"}
        </span>
        <span className={css.label}>{label}</span>
        <span className={css.action}>
          {mine || !playing ? online.openGame : online.watch} <FiArrowRight aria-hidden="true" />
        </span>
      </a>
    </li>
  );
}

function ActiveGames({ state }: { state: State }) {
  const { home, online } = useMessages();
  const alias = state.session?.alias;
  const games = state.status === "live" ? state.lobby?.games : undefined;
  // Keep returning players' boards first, then games to watch and available seats.
  function priority(g: Listing) {
    if (alias && (g.creator === alias || g.guest === alias)) return 0;
    if (g.status === "playing") return 1;
    if (g.status === "open" && g.present) return 2;
    return 3;
  }
  const active = games?.filter(g => priority(g) < 3).sort((a, b) => priority(a) - priority(b));
  return (
    <section aria-labelledby="active-games">
      <header className={css.heading}>
        <h2 id="active-games">{home.active}</h2>
        {!!active?.length && <a href="/online">{home.all} <FiArrowRight aria-hidden="true" /></a>}
      </header>
      {!active ? (
        <p className={css.empty} role="status">
          {state.status === "connecting" && !state.error ? online.connecting :
            state.status === "reload_required" ? online.reload_required : home.unavailable}
        </p>
      ) : active.length ? (
        <ul className={css.games}>
          {active.slice(0, 6).map(game => <GameLink key={game.id} game={game} alias={alias} />)}
        </ul>
      ) : (
        <div className={css.empty}>
          <strong>{home.empty}</strong>
          <p>{home.invite}</p>
        </div>
      )}
    </section>
  );
}

export function Home({ state }: { state: State }) {
  const { appName, home } = useMessages();
  return (
    <main className={`${css.wrap} app-screen`}>
      <header className={css.header}>
        <h1><FaChessKnight aria-hidden="true" />{appName}</h1>
        <LanguageSelector />
      </header>
      <section className={css.feature}>
        <h2>{home.online}</h2>
        <p>{home.intro}</p>
        <nav>
          <a href="/online">{home.lobby} <FiArrowRight aria-hidden="true" /></a>
          <a href="/?play=offline"><FiMonitor aria-hidden="true" /> {home.offline}</a>
        </nav>
        {illustration}
      </section>
      <ActiveGames state={state} />
      <SourceFooter />
    </main>
  );
}
