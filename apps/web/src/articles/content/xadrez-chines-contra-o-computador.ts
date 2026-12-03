// Brazilian Portuguese translation of the Pikafish page, at its own slug.
//
// NOT a second article. pikafish is the single structural source; this file is
// only the dictionary that turns its strings Portuguese, the same mechanism as
// the Vietnamese choi-co-tuong-voi-may (derived-translation.ts). A new English
// string appears here in English until a line is added below, and
// derived-translation.coverage.test.ts fails until it is.
//
// The slug is the phrase Brazilian players search, `xadrez chinês contra o
// computador`, rather than a /pt/ prefix: the prefix belongs to interface
// locales, and Portuguese is a content language only (#1325).
//
// Machine-drafted 2026-12-03, not native-reviewed. Piece names match
// regras-do-xadrez-chines: general, conselheiro, elefante, cavalo, carro,
// canhão, soldado. Pieces stand on points (pontos), never squares. Engine and
// variant names (Pikafish, Fairy-Stockfish, PikaJieQi, jqe, AB-JChess, jieqi,
// banqi, flip jungle) stay as the site names them.

import { deriveTranslation } from '../derived-translation.js';
import { pikafishArticle } from './pikafish.js';

// The ladder tables carry one Play link per bot; the ids mirror pikafish.ts.
// A bot added there shows its link in English here until it is added below,
// which the page review catches (table cells are not in the coverage gate).
const XIANGQI_ENGINE_IDS = [
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `fairy-stockfish-xiangqi-level-${n}`),
  'pikafish-xiangqi-level-8',
];
const JIEQI_ENGINE_IDS = [
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => `pikafish-jieqi-level-${n}`),
  'pikafish-jieqi-strongest',
  'jqe-jieqi',
  'ab-jchess-jieqi',
];
const PLAY_LINKS: Record<string, string> = Object.fromEntries([
  ...XIANGQI_ENGINE_IDS.map((id) => {
    const href = `/?play=computer&gameSpecId=xiangqi&engineId=${id}`;
    return [`[Play](${href})`, `[Jogar](${href})`];
  }),
  ...JIEQI_ENGINE_IDS.map((id) => {
    const href = `/?play=computer&gameSpecId=jieqi&engineId=${id}`;
    return [`[Play](${href})`, `[Jogar](${href})`];
  }),
]);
const LEVEL_LABELS: Record<string, string> = Object.fromEntries([
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [
    `Fairy-Stockfish Level ${n}`,
    `Fairy-Stockfish nível ${n}`,
  ]),
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`Pikafish Level ${n}`, `Pikafish nível ${n}`]),
]);

export const XADREZ_CHINES_CONTRA_O_COMPUTADOR_PT: Record<string, string> = {
  // Front matter
  'Pikafish on Mistboard': 'Xadrez chinês contra o computador: Pikafish no Mistboard',
  'Play Pikafish online': 'Xadrez chinês contra o computador',
  'Play Pikafish Online: Free Xiangqi Engine, No Download':
    'Xadrez chinês contra o computador: jogue com o Pikafish grátis',
  'Play Pikafish free in your browser, with no account and nothing to install. Set up a position or import a game, and Pikafish shows its evaluation and best line. Eight easier levels sit below it, and the official project is linked for the download.':
    'Jogue xadrez chinês (xiangqi) contra o computador no navegador, grátis, sem conta e sem instalar nada: o Pikafish e oito níveis mais fáceis. Monte uma posição ou importe uma partida e o Pikafish mostra a avaliação e a melhor linha.',
  'Xiangqi players looking for somewhere to play or analyze with Pikafish.':
    'Jogadores de xadrez chinês que procuram onde jogar contra o computador ou analisar com o Pikafish.',
  'Play Pikafish (3M nodes) or eight Fairy-Stockfish levels (1637 to 2304) in your browser, free with no account.':
    'Jogue contra o Pikafish (3 milhões de nós) ou oito níveis do Fairy-Stockfish (1637 a 2304) no navegador, grátis e sem conta.',
  'Analyze positions or custom endgames locally with browser Pikafish (11 MB net loaded once).':
    'Analise posições ou finais montados por você com o Pikafish no navegador (rede de 11 MB baixada uma vez).',
  'Play eight levels of PikaJieQi without hidden-piece leaks, plus post-game review that separates skill from luck.':
    'Jogue oito níveis do PikaJieQi sem vazamento de peças ocultas, com uma revisão pós-partida que separa habilidade de sorte.',

  // Intro
  'Pikafish is an open-source xiangqi engine built from Stockfish. Play it or analyze a position in your browser, free and without an account.':
    'O Pikafish é um motor de xadrez chinês (xiangqi) de código aberto, derivado do Stockfish. Jogue contra ele ou analise uma posição no navegador, grátis e sem conta.',
  'Play Pikafish': 'Jogar contra o Pikafish',
  'Analyze with Pikafish': 'Analisar com o Pikafish',
  'For an easier game, start on Fairy-Stockfish [level 1](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-1), [level 4](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-4) or [level 8](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-8), or pick any level from the [play menu](/?play=computer&gameSpecId=xiangqi).':
    'Para uma partida mais fácil, comece no Fairy-Stockfish [nível 1](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-1), [nível 4](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-4) ou [nível 8](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-8), ou escolha qualquer nível no [menu de jogo](/?play=computer&gameSpecId=xiangqi).',
  'On the [analysis board](/analysis/xiangqi), paste a FEN or game record, or arrange a position in the [board editor](/editor/xiangqi). Browser analysis loads an 11 MB net once. For the standalone engine, download a release from the [official Pikafish project](https://github.com/official-pikafish/Pikafish).':
    'No [tabuleiro de análise](/analysis/xiangqi), cole uma FEN ou o registro de uma partida, ou monte uma posição no [editor de tabuleiro](/editor/xiangqi). A análise no navegador baixa uma rede de 11 MB uma única vez. Para o motor independente, baixe uma versão no [projeto oficial do Pikafish](https://github.com/official-pikafish/Pikafish).',

  // Play against Pikafish
  'Play against Pikafish': 'Jogue contra o Pikafish',
  'On the server, Pikafish searches three million positions a move. Below it sit eight Fairy-Stockfish levels, from 1637 at Level 1 up to 2304 at Level 8 (NNUE, one million nodes). Every rating comes from engine-versus-engine matches on Mistboard, anchored at 1500 to random legal moves.':
    'No servidor, o Pikafish examina três milhões de posições por lance. Abaixo dele ficam oito níveis do Fairy-Stockfish, de 1637 no nível 1 até 2304 no nível 8 (NNUE, um milhão de nós). Cada rating vem de partidas entre motores no Mistboard, ancoradas em 1500 para lances legais aleatórios.',
  'Teal bars: Fairy-Stockfish Levels 1 to 8. Amber bar: Pikafish. Whiskers mark rating uncertainty.':
    'Barras verde-azuladas: Fairy-Stockfish, níveis 1 a 8. Barra âmbar: Pikafish. As hastes marcam a incerteza do rating.',
  'Measured September 2026 (anchor: random legal moves = 1500). Pikafish was rated at 3M nodes before moving to the CC0 net in November 2026.':
    'Medido em setembro de 2026 (âncora: lances legais aleatórios = 1500). O Pikafish foi avaliado com 3 milhões de nós antes de passar para a rede CC0 em novembro de 2026.',
  Opponent: 'Adversário',
  Start: 'Jogar',

  // Fairy-Stockfish Level 8 vs. Pikafish
  'Fairy-Stockfish Level 8 vs. Pikafish': 'Fairy-Stockfish nível 8 contra o Pikafish',
  'Pikafish (Red, 3M nodes) against Fairy-Stockfish Level 8 (Black, 1M nodes) at their live Mistboard settings, both on the CC0 xiangqi net, from a Same-Direction Cannon opening. Black slips on move 21 and Red mates on ply 111; both engines evaluated every position.':
    'Pikafish (Vermelho, 3 milhões de nós) contra Fairy-Stockfish nível 8 (Preto, 1 milhão de nós) nas configurações em uso no Mistboard, ambos com a rede CC0 de xiangqi, a partir de uma abertura de canhões na mesma direção. O Preto erra no lance 21 e o Vermelho dá mate no meio-lance 111; os dois motores avaliaram cada posição.',
  'Xiangqi study: Pikafish vs Fairy-Stockfish Level 8':
    'Estudo de xadrez chinês: Pikafish contra Fairy-Stockfish nível 8',
  'Teal line: Fairy-Stockfish Level 8. Amber line: Pikafish.':
    'Linha verde-azulada: Fairy-Stockfish nível 8. Linha âmbar: Pikafish.',

  // Pikafish at jieqi
  'Pikafish at jieqi': 'O Pikafish no jieqi',
  '[Jieqi](/rules/jieqi) is xiangqi with every piece except the generals placed face-down. Mistboard runs [PikaJieQi](https://github.com/brianhliou/pikafish-jieqi-wasm) across eight measured levels, with [jqe](/blog/jqe) and [AB-JChess](/blog/ab-jchess) above it. The engine receives only the public face-down board; a build test fails if a hidden piece ever leaks into its payload. [Jieqi on Mistboard](/blog/jieqi-platform) covers the rest.':
    'O [jieqi](/rules/jieqi) é o xadrez chinês com todas as peças, exceto os generais, colocadas viradas para baixo. O Mistboard roda o [PikaJieQi](https://github.com/brianhliou/pikafish-jieqi-wasm) em oito níveis medidos, com o [jqe](/blog/jqe) e o [AB-JChess](/blog/ab-jchess) acima dele. O motor recebe apenas o tabuleiro público, com as peças viradas para baixo; um teste de build falha se uma peça oculta vazar para os dados que ele recebe. [Jieqi no Mistboard](/blog/jieqi-platform) explica o resto.',
  'Teal bars: Pikafish Levels 1 to 7. Amber bar: Pikafish Level 8. Grey bars: jqe and AB-JChess. Whiskers mark rating uncertainty.':
    'Barras verde-azuladas: Pikafish, níveis 1 a 7. Barra âmbar: Pikafish nível 8. Barras cinza: jqe e AB-JChess. As hastes marcam a incerteza do rating.',
  'Measured November 2026 (anchor: random legal moves = 1500).':
    'Medido em novembro de 2026 (âncora: lances legais aleatórios = 1500).',
  'Pikafish Level 7 (Red) against Pikafish Level 8 (Black), played and evaluated on public positions only. Level 7 builds an early edge before Level 8 takes over in the middlegame and mates on ply 62.':
    'Pikafish nível 7 (Vermelho) contra Pikafish nível 8 (Preto), jogada e avaliada apenas com as posições públicas. O nível 7 abre uma vantagem cedo, mas o nível 8 assume o controle no meio-jogo e dá mate no meio-lance 62.',
  'Jieqi study: Pikafish Level 7 vs Pikafish Level 8':
    'Estudo de jieqi: Pikafish nível 7 contra Pikafish nível 8',
  'Teal line: Pikafish Level 7. Amber line: Pikafish Level 8. Dice marks show flip luck.':
    'Linha verde-azulada: Pikafish nível 7. Linha âmbar: Pikafish nível 8. Os dados marcam a sorte das revelações.',
  'Play Pikafish at jieqi': 'Jogar jieqi contra o Pikafish',

  // Analysis, board editor and game review
  'Analysis, board editor and game review': 'Análise, editor de tabuleiro e revisão de partidas',
  'The [analysis board](/analysis/xiangqi) runs Pikafish in your browser via WebAssembly, so nothing you analyze leaves your device. Paste a FEN or move list, or set up an endgame point by point in the [board editor](/editor/xiangqi), then switch on the engine. The 11 MB net downloads once.':
    'O [tabuleiro de análise](/analysis/xiangqi) roda o Pikafish no seu navegador via WebAssembly, então nada do que você analisa sai do seu aparelho. Cole uma FEN ou uma lista de lances, ou monte um final ponto por ponto no [editor de tabuleiro](/editor/xiangqi), e depois ligue o motor. A rede de 11 MB é baixada uma única vez.',
  'Every finished xiangqi game on the site can also be sent for server review: Pikafish flags mistakes, blunders and missed lines across the move list. In jieqi, banqi and flip jungle, review prices every flip so you see choices apart from luck ([Separating skill from luck](/blog/skill-vs-luck)).':
    'Toda partida de xadrez chinês terminada no site também pode ir para a revisão no servidor: o Pikafish aponta imprecisões, erros graves e linhas perdidas ao longo da lista de lances. No jieqi, no banqi e no flip jungle, a revisão dá um valor a cada revelação, para você ver as escolhas separadas da sorte ([Separando habilidade de sorte](/blog/skill-vs-luck)).',

  // Download and source
  'Download and source': 'Download e código-fonte',
  'To run Pikafish on your own computer, download a release from the [official Pikafish project](https://github.com/official-pikafish/Pikafish), which hosts the source code and build instructions. Its home page is [pikafish.com](https://pikafish.com/).':
    'Para rodar o Pikafish no seu próprio computador, baixe uma versão no [projeto oficial do Pikafish](https://github.com/official-pikafish/Pikafish), que hospeda o código-fonte e as instruções de compilação. A página do projeto é [pikafish.com](https://pikafish.com/).',
  'Pikafish is free software under GPL-3.0. Mistboard runs it with the CC0 xiangqi net from [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE). The [source page](/source) lists every engine on the site with its licence and source code.':
    'O Pikafish é software livre sob a licença GPL-3.0. O Mistboard o roda com a rede CC0 de xiangqi do [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE). A [página de código-fonte](/source) lista cada motor do site com a sua licença e o seu código.',

  // Questions
  Questions: 'Perguntas',
  'Can I play Pikafish online?': 'Posso jogar contra o Pikafish online?',
  'Yes. Select Play Pikafish to pick your side and clock and start a game in your browser. The same setup panel offers eight easier Fairy-Stockfish levels.':
    'Sim. Toque em Jogar contra o Pikafish para escolher o seu lado e o relógio e começar uma partida no navegador. O mesmo painel oferece oito níveis mais fáceis do Fairy-Stockfish.',
  'Can I analyze with Pikafish online?': 'Posso analisar com o Pikafish online?',
  'Yes. Open the analysis board, enter a position or import a game, and switch on the engine. Pikafish runs locally in your browser after loading an 11 MB net once.':
    'Sim. Abra o tabuleiro de análise, insira uma posição ou importe uma partida e ligue o motor. O Pikafish roda no seu navegador depois de baixar uma rede de 11 MB uma única vez.',
  'Can I use Pikafish on iPhone, iPad or Android without an app?':
    'Posso usar o Pikafish no iPhone, iPad ou Android sem aplicativo?',
  'Yes. Mistboard works in mobile browsers on iOS and Android with nothing to install. Bot games run on Mistboard servers so play stays fast on any phone.':
    'Sim. O Mistboard funciona nos navegadores de celular do iOS e do Android sem instalar nada. As partidas contra o computador rodam nos servidores do Mistboard, então o jogo continua rápido em qualquer celular.',
  'How do I set up a custom endgame and analyze it with Pikafish?':
    'Como monto um final do meu jeito e o analiso com o Pikafish?',
  'Open the xiangqi board editor, place each general, advisor, elephant, horse, chariot, cannon and soldier on the points you want, pick the side to move, and send the position straight to the analysis board.':
    'Abra o editor de tabuleiro de xadrez chinês, coloque cada general, conselheiro, elefante, cavalo, carro, canhão e soldado nos pontos que quiser, escolha o lado que joga e envie a posição direto para o tabuleiro de análise.',
  'Is it free?': 'É grátis?',
  'Yes. Playing, the bot ladders, jieqi, game review, the board editor and the analysis board are all free, with no account required.':
    'Sim. Jogar, os níveis contra o computador, o jieqi, a revisão de partidas, o editor de tabuleiro e o tabuleiro de análise são todos grátis, sem precisar de conta.',
  'How strong is Pikafish compared to Fairy-Stockfish?':
    'Qual é a força do Pikafish em comparação com o Fairy-Stockfish?',
  'On Mistboard, Pikafish searches three million positions a move and sits at 2334, ahead of Fairy-Stockfish Level 8 at 2304 (one million nodes). Levels 1 to 8 span from 1637 to 2304.':
    'No Mistboard, o Pikafish examina três milhões de posições por lance e tem rating 2334, à frente do Fairy-Stockfish nível 8, com 2304 (um milhão de nós). Os níveis 1 a 8 vão de 1637 a 2304.',
  'Where can I download Pikafish?': 'Onde posso baixar o Pikafish?',
  "Download releases and source from the official Pikafish project on GitHub. That package includes Pikafish's own net, which is stronger than the free CC0 net Mistboard runs.":
    'Baixe as versões e o código-fonte no projeto oficial do Pikafish no GitHub. Esse pacote inclui a rede própria do Pikafish, mais forte que a rede livre CC0 que o Mistboard usa.',
  'Does the jieqi engine see my hidden pieces?': 'O motor de jieqi vê as minhas peças ocultas?',
  'No. PikaJieQi receives only the public face-down board you see, enforced by build tests that fail if a hidden piece identity enters its payload.':
    'Não. O PikaJieQi recebe apenas o tabuleiro público, com as peças viradas para baixo, que você vê; testes de build falham se a identidade de uma peça oculta entrar nos dados que ele recebe.',
  'How does Pikafish at jieqi compare to AB-JChess and jqe?':
    'Como o Pikafish no jieqi se compara ao AB-JChess e ao jqe?',
  'On our November 2026 jieqi ladder (random legal moves = 1500), Pikafish runs from Level 1 at 1760 to Level 8 at 2454, below jqe at 2468 and AB-JChess at 2592.':
    'Na nossa escada de ratings de jieqi de novembro de 2026 (lances legais aleatórios = 1500), o Pikafish vai de 1760 no nível 1 a 2454 no nível 8, abaixo do jqe, com 2468, e do AB-JChess, com 2592.',

  // Chart labels and the card
  'Anchor: random legal = 1500': 'Âncora: lances legais aleatórios = 1500',
  ...LEVEL_LABELS,
  Pikafish: 'Pikafish',
  jqe: 'jqe',
  'AB-JChess': 'AB-JChess',
  XIANGQI: 'XADREZ CHINÊS',
  PIKAFISH: 'PIKAFISH',
  'PLAY IT IN YOUR BROWSER': 'JOGUE NO NAVEGADOR',
  'A card reading Pikafish, play it in your browser':
    'Um cartão com o texto Pikafish, jogue no navegador',
  ...PLAY_LINKS,
};

export const xadrezChinesContraOComputadorArticle = deriveTranslation(pikafishArticle, {
  slug: 'xadrez-chines-contra-o-computador',
  sourceLang: 'pt',
  dict: XADREZ_CHINES_CONTRA_O_COMPUTADOR_PT,
  overrides: {
    // Placeholder far in the future: the page is reviewable in dev and stays
    // out of production until the session dates it into the test window.
    publishedAt: '2027-06-01',
    // A new page: the source's update note describes an edit this page never had.
    updatedAt: undefined,
    updateNote: undefined,
  },
});
