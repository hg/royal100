CREATE TABLE accounts (
 id TEXT PRIMARY KEY, alias TEXT UNIQUE NOT NULL, password BLOB, created INTEGER NOT NULL, network TEXT NOT NULL
);
CREATE INDEX creation ON accounts(created,network);
CREATE INDEX network_creation ON accounts(network,created);
CREATE TABLE sessions (
 digest TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts, generation TEXT UNIQUE NOT NULL,
 expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX session_expiry ON sessions(expires);
CREATE TABLE session_attempts (
 id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, previous TEXT NOT NULL, operation TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX attempt_expiry ON session_attempts(expires);
CREATE TABLE games (
 id TEXT PRIMARY KEY, status TEXT NOT NULL, deadline INTEGER NOT NULL, body BLOB NOT NULL, chat_high INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX active ON games(status,deadline);
CREATE TABLE seats (
 game TEXT REFERENCES games, seat INTEGER CHECK(seat IN (1,2)), account TEXT REFERENCES accounts,
 color TEXT, PRIMARY KEY(game,seat), UNIQUE(game,account)
);
CREATE INDEX account_games ON seats(account,game);
CREATE TABLE receipts (
 account TEXT NOT NULL, window TEXT NOT NULL, nonce TEXT NOT NULL, session TEXT NOT NULL, game TEXT, seq INTEGER,
 received INTEGER NOT NULL, input BLOB NOT NULL CHECK(length(input)<=1024), observed INTEGER NOT NULL,
 attempts INTEGER DEFAULT 0, outcome BLOB CHECK(length(outcome)<=1024), expires INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(account,window,nonce), UNIQUE(game,seq)
);
CREATE INDEX heads ON receipts(game,seq) WHERE outcome IS NULL;
CREATE INDEX recent ON receipts(account,received);
CREATE INDEX expiry ON receipts(expires);
CREATE TABLE frames (
 game TEXT REFERENCES games, number INTEGER NOT NULL, version INTEGER NOT NULL, body BLOB NOT NULL,
 PRIMARY KEY(game,number)
);
CREATE TABLE results (
 game TEXT PRIMARY KEY REFERENCES games, finished INTEGER NOT NULL, reason TEXT NOT NULL, winner TEXT REFERENCES accounts
);
CREATE INDEX winners ON results(winner);
CREATE INDEX archive ON results(finished DESC,game DESC);
CREATE TABLE chat (
 game TEXT REFERENCES games, seq INTEGER NOT NULL, sender TEXT REFERENCES accounts, text TEXT NOT NULL, sent INTEGER NOT NULL,
 PRIMARY KEY(game,seq)
);
PRAGMA user_version = 1;
