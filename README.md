# bau-cua

Game server for a private Bau Cua group game: the banker runs the big screen, everyone bets on their phone, and debts are kept between games.

Settings (environment variables): `MEMBERS`, `FUN`, `GROUP_CODE`, `LEDGER_URL`, `LEDGER_KEY`. Optional: `LEDGER_SINCE`, a time such as `2026-01-31T12:00:00Z`. Games and payments from before it no longer count (they stay in storage).
