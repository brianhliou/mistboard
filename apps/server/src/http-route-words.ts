// The literal path segments of the /api routes, so a loop-stall line can name
// the route a request matched without logging anything a visitor typed (#1379).
// A segment found here is route grammar and is kept; any other segment (an id,
// a slug, a handle, an encoded value) becomes ':id'. The set is closed on
// purpose: an unknown word fails closed to ':id', never to the raw text.
//
// obs.test.ts reads the server's own '/api/...' literals and regex routes and
// fails on a word missing here, so a new route is named the day it lands.
export const HTTP_ROUTE_WORDS: ReadonlySet<string> = new Set(
  `abandon accept account accounts achievements activity admin analysis annotations api
  approve artifacts atomic-xiangqi attempt auth banqi block blocks boards bot-results bots broadcast
  broadcast-push broadcasts calendar categories category chapters chat checkout
  chinese-checkers classical close closure club coaches complete config confirm correspondence
  crazyhouse-xiangqi crosstable current daily dark-xiangqi dashboard data decisions decline
  deploys display-preferences duck-xiangqi email engine-monthly engines eve-games events
  explorer export export.json export.pgn failed fair-play fair-play-scan favorite favorites feedback
  ffq-banqi finished flagged fog fog-xiangqi follow followers following fortress-xiangqi forum
  friends
  from-game game game-data game-moves games generate go globalping-ping gomoku guest-import heartbeat hide historical-xiangqi
  history host import in-progress inbox incoming invite jieqi jobs json jungle jungle-flip latest
  latest-posts leaderboard lifecycle live live-invites live-stats lobby logout mark me mine
  moderation monthly my-request notifications oembed online online-following openapi.json
  opponents path pathname patron pgn ping play playable player players poll portal posts
  practice preferences prewake profile public public-profile puzzle-rating-history puzzles
  quality query quick-pair ramp rating rating-history readouts recent redirect reject
  relations report reports requests resend restart reveal review rooms rounds schedule search seeks
  seen server-status sessions sgf showcase slug snapshot staff start stats status storm
  streak stripe studies study subscribe summary switch tablebase target threads three-kingdoms-banqi
  timeout titles topics translate unread-count unsubscribe users variant-order variant-outcomes verify
  viewer-country vs washington watch webhooks weekly-email xiangqi xiangqi-broadcasts xiangqi-mahjong`.split(
    /\s+/,
  ),
);
