-- Chinese checkers: a side that has not left its starting corner by its
-- deadline move loses, a distinct reason (#1232). Add the value without
-- rewriting any stored result.
ALTER TABLE games
  DROP CONSTRAINT IF EXISTS games_termination_check,
  ADD CONSTRAINT games_termination_check
    CHECK (
      termination IS NULL
      OR termination IN (
        'king-captured',
        'general-captured',
        'timeout',
        'checkmate',
        'draw',
        'resignation',
        'engine-failure',
        'worker-aborted',
        'server-restarted',
        'abandoned',
        'abandonment',
        'no-legal-moves',
        'stalemate',
        'truncated',
        'repetition',
        'progress-clock',
        'race',
        'chasing',
        'perpetual-chase',
        'dead-position',
        'points',
        'home-deadline'
      )
    );
