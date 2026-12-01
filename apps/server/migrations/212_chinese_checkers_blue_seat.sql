-- 212_chinese_checkers_blue_seat.sql
-- Let a seat, a participant and a winner be blue.
--
-- Two-player Chinese checkers (#1232) seats red and blue. The three seat-shaped
-- CHECK constraints were last widened for mahjong's winds (140, 141) and have
-- no blue, so without this a blue seat token insert fails (the player comes
-- back from a refresh as a spectator) and a finished game's recordGameEnd
-- transaction rolls back (no games row, no participants).
--
-- Widening a CHECK cannot invalidate an existing row: additive, no backfill.
-- The user_ratings CHECK is deliberately not touched: the game is casual only.

ALTER TABLE games
  DROP CONSTRAINT IF EXISTS games_result_check,
  ADD CONSTRAINT games_result_check
    CHECK (
      result IS NULL
      OR result IN (
        'white-wins',
        'black-wins',
        'red-wins',
        'blue-wins',
        'east-wins',
        'south-wins',
        'west-wins',
        'north-wins',
        'draw'
      )
    );

ALTER TABLE game_participants
  DROP CONSTRAINT IF EXISTS game_participants_color_check,
  ADD CONSTRAINT game_participants_color_check
    CHECK (color IN ('white', 'black', 'red', 'blue', 'east', 'south', 'west', 'north'));

ALTER TABLE room_seat_tokens
  DROP CONSTRAINT IF EXISTS room_seat_tokens_seat_check,
  ADD CONSTRAINT room_seat_tokens_seat_check
  CHECK (seat IN ('white', 'black', 'red', 'blue', 'east', 'south', 'west', 'north'));
