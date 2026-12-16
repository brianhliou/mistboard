# Documentation

Public docs for contributors. Live status is the site and
[GitHub issues](https://github.com/brianhliou/mistboard/issues); rules for every
game are at [mistboard.com/rules](https://mistboard.com/rules), with the rule
code and tests in `packages/game`.

| Document | Covers |
|---|---|
| [project-direction.md](project-direction.md) | What we build and how we decide. |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Package layout, state model and what each client receives. |
| [file-map.md](file-map.md) | One line per source file: where each piece of the code lives. |
| [persistence.md](persistence.md) | Event log, game records and Postgres. |
| [engine-protocol.md](engine-protocol.md) | The request and response an engine sees. |
| [banqi-engine-providers.md](banqi-engine-providers.md) | Private Banqi executables, authenticated workers and the local integration probe. |
| [engine-pacing.md](engine-pacing.md) | How long a bot takes to reply, and the switches that turn pacing on. |
| [misty-analysis-win-scale.md](misty-analysis-win-scale.md) | How each engine's scores become the win chances behind review grades. |
| [rapfi-strongest.md](rapfi-strongest.md) | The Gomoku bot's top-level search policy and the games that measured it. |
| [ffq-banqi-rules.md](ffq-banqi-rules.md) | Fanfanqi rules as the game package implements them. |
| [broadcast-push-api.md](broadcast-push-api.md) | Sending games from a clock or scoring app to a live broadcast. |
| [live-invites.md](live-invites.md) | The account API behind direct invites to a live game. |
| [translations.md](translations.md) | English source copy and the other languages. |
| [green-releases.md](green-releases.md) | The local production smoke and the hosted CI a release waits for. |
| [perf/move-latency/](perf/move-latency/README.md) | The local benchmark for how fast a move reaches back to its player. |
| [perf/critical-path-bytes/](perf/critical-path-bytes/) | Compressed size of the scripts a page loads before it shows, one record per measured build. |

Start with the [README](../README.md) and [CONTRIBUTING.md](../CONTRIBUTING.md).
