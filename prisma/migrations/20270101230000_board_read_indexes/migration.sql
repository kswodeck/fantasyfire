-- One season of a player's games, which every board and player page reads. The existing
-- (playerId, gameId) index made each read walk the player's whole career.
CREATE INDEX "PlayerGameStat_playerId_season_idx" ON "PlayerGameStat"("playerId", "season");

-- Which books, and which players, have lines: answered from the index alone. It starts
-- with the same columns as the old (sport, gameDate) index, so it replaces that one.
CREATE INDEX "ProvidedLine_sport_gameDate_source_playerId_idx" ON "ProvidedLine"("sport", "gameDate", "source", "playerId");
DROP INDEX "ProvidedLine_sport_gameDate_idx";
