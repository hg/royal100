import { parseState, type SerializedState } from "./state.ts";

export interface SavedGame {
  id: string;
  createdAt: number;
  updatedAt: number;
  fileName?: string;
  result: SerializedState["state"];
  clocks: SerializedState["clocks"];
  config: SerializedState["config"];
  moveCount: number;
}

const summaries = "summaries";
const snapshots = "snapshots";
const changes = new EventTarget();
let connection: Promise<IDBDatabase> | undefined;

export function subscribeToSavedGames(onChange: () => void) {
  changes.addEventListener("change", onChange);
  return () => changes.removeEventListener("change", onChange);
}

function openDatabase() {
  if (!connection) {
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("royal100-games", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(summaries, { keyPath: "id" });
        request.result.createObjectStore(snapshots);
      };
      request.onerror = () => reject(request.error);
      let blocked = false;
      request.onblocked = () => {
        blocked = true;
        reject(new Error("The saved games database is blocked by another tab"));
      };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) {
          db.close();
          return;
        }
        db.onclose = () => { if (connection === opening) connection = undefined; };
        db.onversionchange = () => {
          db.close();
          if (connection === opening) connection = undefined;
        };
        resolve(db);
      };
    });
    connection = opening;
    void opening.catch(() => { if (connection === opening) connection = undefined; });
  }
  return connection;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("The saved game transaction was canceled"));
  });
}

export async function listSavedGames(): Promise<SavedGame[]> {
  const db = await openDatabase();
  const games: SavedGame[] = await requestResult(db.transaction(summaries).objectStore(summaries).getAll());
  return games.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function readSavedGame(id: string): Promise<SerializedState> {
  const db = await openDatabase();
  const state = await requestResult(db.transaction(snapshots).objectStore(snapshots).get(id));
  if (!state) throw new Error("The saved game no longer exists");
  const decoded = parseState(JSON.stringify(state));
  if (!decoded) throw new Error("Invalid saved game");
  return decoded;
}

export async function deleteSavedGame(id: string) {
  const db = await openDatabase();
  const transaction = db.transaction([summaries, snapshots], "readwrite", { durability: "strict" });
  const done = committed(transaction);
  transaction.objectStore(summaries).delete(id);
  transaction.objectStore(snapshots).delete(id);
  await done;
  changes.dispatchEvent(new Event("change"));
}

async function writeSavedGame(game: SavedGame, state: SerializedState, updating: boolean) {
  const db = await openDatabase();
  // Keep the lightweight list and full move history in sync, even if a write fails.
  const transaction = db.transaction([summaries, snapshots], "readwrite", { durability: "strict" });
  const done = committed(transaction);
  const index = transaction.objectStore(summaries);
  const data = transaction.objectStore(snapshots);
  const request = index.getKey(game.id);
  request.onsuccess = () => {
    const exists = request.result !== undefined;
    if (exists !== updating) {
      // A different tab may have deleted the slot since the last checkpoint.
      transaction.abort();
      return;
    }
    index.put(game);
    data.put(state, game.id);
  };
  await done;
  changes.dispatchEvent(new Event("change"));
}

// A writer owns only the slot it creates. Loading a save never grants write access to it.
export function createSavedGameWriter(fileName?: string) {
  let id: string | undefined;
  let createdAt: number;
  let updating = false;
  let pending = Promise.resolve();
  return (state: SerializedState): Promise<SavedGame> => {
    state = structuredClone(state);
    const updatedAt = Date.now();
    const write = pending.then(async () => {
      if (!id) {
        id = crypto.randomUUID();
        createdAt = updatedAt;
      }
      const game: SavedGame = {
        id, createdAt, updatedAt, fileName,
        result: state.state, clocks: state.clocks, config: state.config, moveCount: state.moves.length,
      };
      await writeSavedGame(game, state, updating);
      updating = true;
      return game;
    });
    pending = write.then(() => undefined, () => undefined);
    return write;
  };
}

let persistenceRequest: Promise<boolean> | undefined;

export function requestGameStoragePersistence() {
  return persistenceRequest ??= (async () => {
    try {
      return await navigator.storage?.persist?.() ?? false;
    } catch {
      return false;
    }
  })();
}

export async function hasPersistentGameStorage() {
  try {
    return await navigator.storage?.persisted?.() ?? false;
  } catch {
    return false;
  }
}
