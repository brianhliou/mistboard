// Brazilian Portuguese translation of the xiangqi rules page, at its own slug.
//
// NOT a second article. xiangqi is the single structural source; this file is
// only the dictionary that turns its strings Portuguese, the same mechanism as
// the Vietnamese luat-co-tuong (derived-translation.ts). A new English string
// appears here in English until a line is added below, and
// derived-translation.coverage.test.ts fails until it is.
//
// The slug is the phrase Brazilian players search, `regras do xadrez chinês`,
// rather than a /pt/ prefix: the prefix belongs to interface locales, and
// Portuguese is a content language only (#1325).
//
// kind: 'article' rather than the source's 'rules', as for luat-co-tuong: the
// /rules/<slug> surface is the variant's own rules page, and this translation
// lives at /blog/regras-do-xadrez-chines.
//
// Machine-drafted 2026-12-03, not native-reviewed. Machine translation is the
// shipping standard. Piece names follow the usual Portuguese terms: general,
// conselheiro, elefante, cavalo, carro, canhão, soldado. Pieces stand on
// points (pontos), never squares.

import { deriveTranslation } from '../derived-translation.js';
import { xiangqiArticle } from './xiangqi.js';

export const REGRAS_DO_XADREZ_CHINES_PT: Record<string, string> = {
  // Front matter
  'Xiangqi Rules': 'Regras do xadrez chinês',
  'Xiangqi Rules: How to Play Chinese Chess': 'Regras do xadrez chinês (xiangqi): como jogar',
  'A river, a palace, and cannons that jump to capture.':
    'Um rio, um palácio e canhões que saltam para capturar.',
  'The rules of xiangqi for chess players: the palace and river, cannon screens, facing generals, perpetual check, notation, and a famous game to play through. Playable on Mistboard against the Pikafish engine or a friend.':
    'As regras do xadrez chinês (xiangqi) para quem joga xadrez: palácio e rio, o anteparo do canhão, generais frente a frente, xeque perpétuo, notação e uma partida famosa. Jogue no Mistboard contra o Pikafish ou um amigo.',
  'Red moves first on a board of 9 files and 10 ranks. Generals and advisors stay in their palaces; elephants cannot cross the river.':
    'O Vermelho joga primeiro, num tabuleiro de 9 colunas e 10 fileiras. Generais e conselheiros ficam no palácio; os elefantes não podem atravessar o rio.',
  'Cannons capture by jumping exactly one screen. Horses and elephants can be blocked; soldiers gain sideways movement after crossing the river.':
    'O canhão captura saltando exatamente um anteparo. Cavalos e elefantes podem ser bloqueados; os soldados passam a andar para os lados depois de atravessar o rio.',
  'Checkmate wins, and a player with no legal move loses. Generals may never face each other on a clear file.':
    'O xeque-mate vence, e quem não tem lance legal perde. Os dois generais nunca podem ficar frente a frente numa coluna livre.',
  'Players new to Xiangqi, and chess players who want to learn xiangqi and play it on Mistboard.':
    'Quem está começando no xadrez chinês, e jogadores de xadrez que querem aprender xiangqi e jogar no Mistboard.',
  'Xiangqi, also known as Chinese chess, is played by Red and Black on the points of a 9 by 10 board. Red moves first. The goal is to checkmate the enemy general.':
    'O xiangqi, também chamado de xadrez chinês, é jogado pelo Vermelho e pelo Preto nos pontos de um tabuleiro de 9 por 10. O Vermelho joga primeiro. O objetivo é dar xeque-mate no general adversário.',

  // The board and setup
  'The board and setup': 'O tabuleiro e a posição inicial',
  '**Pieces stand on points**, where the lines cross. The board has 9 files and 10 ranks.':
    '**As peças ficam nos pontos**, onde as linhas se cruzam. O tabuleiro tem 9 colunas e 10 fileiras.',
  '**The river splits the board in half.** Elephants never cross it; soldiers gain a sideways step once they do.':
    '**O rio divide o tabuleiro ao meio.** Os elefantes nunca o atravessam; os soldados, depois de atravessá-lo, ganham um passo para o lado.',
  "**The palace is the 3 by 3 box** marked with diagonals on each side's back ranks. The general and advisors never leave it.":
    '**O palácio é a área de 3 por 3** marcada com diagonais nas últimas fileiras de cada lado. O general e os conselheiros nunca saem dele.',
  '**Each side has 16 pieces:** one general, two advisors, two elephants, two horses, two chariots, two cannons and five soldiers.':
    '**Cada lado tem 16 peças:** um general, dois conselheiros, dois elefantes, dois cavalos, dois carros, dois canhões e cinco soldados.',
  '**The back rank holds, from edge to edge,** a chariot, horse, elephant, advisor, general, advisor, elephant, horse and chariot. The cannons stand two ranks ahead on the b and h files, and the soldiers one rank further on the a, c, e, g and i files.':
    '**A última fileira tem, de uma ponta à outra,** carro, cavalo, elefante, conselheiro, general, conselheiro, elefante, cavalo e carro. Os canhões ficam duas fileiras à frente, nas colunas b e h, e os soldados uma fileira além, nas colunas a, c, e, g e i.',

  // The pieces
  'The pieces': 'Como as peças se movem',
  '**A piece captures by landing on an enemy piece.** No piece moves through an occupied point, except the cannon when it captures.':
    '**Uma peça captura ao parar sobre uma peça adversária.** Nenhuma peça passa por um ponto ocupado, a não ser o canhão quando captura.',
  General: 'General',
  '**The general moves one point along a line** and never leaves its palace.':
    '**O general anda um ponto ao longo de uma linha** e nunca sai do palácio.',
  '**The generals may never face each other** on a file with nothing between them. A move that opens that file is illegal, so a general guards the file in front of it like a chariot.':
    '**Os generais nunca podem ficar frente a frente** numa coluna sem nada entre eles. Um lance que abre essa coluna é ilegal, então o general controla a coluna à sua frente como um carro.',
  Advisor: 'Conselheiro',
  '**The advisor moves one point diagonally** and never leaves its palace, so it has only five points to stand on.':
    '**O conselheiro anda um ponto na diagonal** e nunca sai do palácio, então só tem cinco pontos onde ficar.',
  Elephant: 'Elefante',
  "**The elephant moves exactly two points diagonally** and never crosses the river, so it has seven points on its own half. A piece on the point in between blocks the move; that point is called the elephant's eye.":
    '**O elefante anda exatamente dois pontos na diagonal** e nunca atravessa o rio, então tem sete pontos na sua metade. Uma peça no ponto do meio bloqueia o lance; esse ponto se chama olho do elefante.',
  Horse: 'Cavalo',
  '**The horse moves one point along a line, then one point diagonally outward.** It moves like a chess knight, but it cannot jump.':
    '**O cavalo anda um ponto ao longo de uma linha e depois um ponto na diagonal, para fora.** Ele se move como o cavalo do xadrez, mas não pode saltar.',
  "**A piece on the first point blocks that move.** That point is called the horse's leg. At the start, the elephant beside each horse blocks its way toward the centre.":
    '**Uma peça no primeiro ponto bloqueia esse lance.** Esse ponto se chama perna do cavalo. No início, o elefante ao lado de cada cavalo bloqueia o caminho dele para o centro.',
  Chariot: 'Carro',
  '**The chariot moves any distance along a line**, like a chess rook. It is the strongest piece on the board.':
    '**O carro anda qualquer distância ao longo de uma linha**, como a torre do xadrez. É a peça mais forte do tabuleiro.',
  Cannon: 'Canhão',
  '**The cannon moves like a chariot when it is not capturing.**':
    '**Quando não está capturando, o canhão se move como o carro.**',
  '**To capture, the cannon jumps exactly one piece**, of either colour, and lands on the enemy piece beyond it. The piece it jumps is called the screen. Here the red cannon jumps the black cannon and takes the horse behind it.':
    '**Para capturar, o canhão salta exatamente uma peça**, de qualquer cor, e para sobre a peça adversária logo depois. A peça saltada se chama anteparo. Aqui o canhão vermelho salta o canhão preto e captura o cavalo atrás dele.',
  Soldier: 'Soldado',
  '**The soldier moves one point straight forward and never backward**, and it captures the same way. Once it crosses the river it may also step one point sideways, and on the last rank it can only step sideways. It never promotes.':
    '**O soldado anda um ponto para a frente e nunca para trás**, e captura do mesmo jeito. Depois de atravessar o rio, também pode andar um ponto para o lado, e na última fileira só pode andar para o lado. Ele nunca é promovido.',

  // Check, checkmate, and draws
  'Check, checkmate, and draws': 'Xeque, xeque-mate e empate',
  '**Answer every check.** A move that leaves your own general attacked is illegal. A general can help mate from the far end of an open file, because the enemy general may not step onto that file.':
    '**Todo xeque precisa ser respondido.** Um lance que deixa o seu próprio general atacado é ilegal. O general pode ajudar no mate da outra ponta de uma coluna aberta, porque o general adversário não pode entrar nessa coluna.',
  When: 'Quando',
  Result: 'Resultado',
  'You have no legal move and are in check': 'Você não tem lance legal e está em xeque',
  'Checkmate: you lose.': 'Xeque-mate: você perde.',
  'You have no legal move and are not in check': 'Você não tem lance legal e não está em xeque',
  'Stalemate: you lose too.': 'Afogamento: você também perde.',
  'The same position, with the same side to move, comes a third time':
    'A mesma posição, com o mesmo lado a jogar, aparece pela terceira vez',
  '120 plies (60 moves each) pass without a capture':
    '120 meios-lances (60 lances de cada lado) passam sem nenhuma captura',
  'Draw.': 'Empate.',
  // WXF chase rule (2026-12-15), machine-drafted, not native-reviewed.
  'The game usually ends, as a loss or a draw: see Repetition below.':
    'A partida normalmente termina, em derrota ou empate: veja Repetição abaixo.',
  'Repetition':
    'Repetição',
  '**The game ends when the same position, with the same side to move, comes a third time.** Who loses, if anyone, depends on what each side did on its moves between the first time and the third. You lose this way only on your own move: if your opponent makes the third repetition, the game goes on, and you lose by repeating again.':
    '**A partida termina quando a mesma posição, com o mesmo lado a jogar, aparece pela terceira vez.** Se alguém perde depende do que cada lado fez nos seus lances entre a primeira vez e a terceira. Você só perde assim no seu próprio lance: se o adversário fizer a terceira repetição, a partida continua, e você perde se repetir de novo.',
  '**A player who gave check on every one of those moves loses.** This is perpetual check.':
    '**Quem deu xeque em todos esses lances perde.** Isso é o xeque perpétuo.',
  '**A player who chased the same piece on every one of those moves loses.** To chase a piece is to threaten to capture it on the next move. This is perpetual chase.':
    '**Quem perseguiu a mesma peça em todos esses lances perde.** Perseguir uma peça é ameaçar capturá-la no lance seguinte. Isso é a perseguição perpétua.',
  '**Only an unprotected piece can be chased**, with exceptions: a horse or cannon chases a chariot even when the chariot is protected, and so does an advisor or elephant that threatens a chariot, horse or cannon.':
    '**Só uma peça desprotegida pode ser perseguida**, com exceções: um cavalo ou canhão persegue um carro mesmo quando o carro está protegido, e o mesmo vale para um conselheiro ou elefante que ameaça um carro, cavalo ou canhão.',
  '**Generals and soldiers never chase.** A soldier that has not crossed the river cannot be chased, and two pieces of the same kind that attack each other do not chase.':
    '**Generais e soldados nunca perseguem.** Um soldado que não atravessou o rio não pode ser perseguido, e duas peças do mesmo tipo que se atacam não perseguem.',
  '**Check counts before chase.** A move that gives check, or that answers one, is never a chase. A player who checked on every move loses even if the other chased. If both checked, or both chased, or neither did, it is a draw.':
    '**O xeque conta antes da perseguição.** Um lance que dá xeque, ou que responde a um, nunca é perseguição. Quem deu xeque em todos os lances perde mesmo que o outro tenha perseguido. Se os dois deram xeque, ou os dois perseguiram, ou nenhum, é empate.',
  '**Mistboard asks before you play a move that would lose this way.** The question follows your setting for confirming game-ending actions.':
    '**O Mistboard pergunta antes de você jogar um lance que perderia assim.** A pergunta segue a sua configuração de confirmar ações que encerram a partida.',
  'Older games':
    'Partidas antigas',
  'Games started before 15 December 2026 judge only perpetual check, so a repeated chase there is a draw. In games started before 31 December 2026, you also lose when your opponent makes the third repetition. Games started before the 120-ply limit keep their 60-ply limit.':
    'Partidas começadas antes de 15 de dezembro de 2026 julgam só o xeque perpétuo, então nelas uma perseguição repetida é empate. Em partidas começadas antes de 31 de dezembro de 2026, você também perde quando o adversário faz a terceira repetição. Partidas começadas antes do limite de 120 meios-lances mantêm o antigo limite de 60.',
  '**Perpetual check loses** for the side giving it, where chess would call it a draw. So does chasing one piece forever.':
    '**O xeque perpétuo perde** para quem o dá, onde no xadrez seria empate. Perseguir uma peça para sempre também.',
  'No. A side that gives check on every move and repeats the position a third time loses. A side that chased the same piece on every move loses the same way. Otherwise it is a draw.':
    'Não. Quem dá xeque em todos os lances e repete a posição pela terceira vez perde. Quem perseguiu a mesma peça em todos os lances perde da mesma forma. Nos outros casos é empate.',

  // For chess players
  'For chess players': 'Para quem joga xadrez',
  '**Stalemate loses** for the player who cannot move. It is no escape from a lost game.':
    '**O afogamento perde** para quem não pode jogar. Não é uma saída para uma partida perdida.',
  '**The generals may not face each other**, so a piece standing between them may be pinned there.':
    '**Os generais não podem ficar frente a frente**, então uma peça entre eles pode ficar cravada ali.',
  '**A piece between an enemy cannon and your general** is a screen: the cannon then gives check.':
    '**Uma peça entre um canhão adversário e o seu general** é um anteparo: o canhão então dá xeque.',
  '**Horses and elephants can be blocked.** Check the leg and the eye before you plan a move.':
    '**Cavalos e elefantes podem ser bloqueados.** Olhe a perna do cavalo e o olho do elefante antes de planejar um lance.',
  '**Soldiers capture straight ahead, never diagonally, and never promote.**':
    '**Os soldados capturam para a frente, nunca na diagonal, e nunca são promovidos.**',
  '**There is no castling and no double first step.**':
    '**Não existe roque, nem passo duplo no primeiro lance.**',

  // Reading xiangqi moves
  'Reading xiangqi moves': 'Como ler os lances do xiangqi',
  "**Algebraic notation is the default here outside Chinese.** Files run a to i from Red's left and ranks 1 to 10 from Red's side, so the central cannon opening is **Che3**.":
    '**A notação algébrica é o padrão aqui, fora da interface em chinês.** As colunas vão de a até i a partir da esquerda do Vermelho, e as fileiras de 1 a 10 a partir do lado do Vermelho, então a abertura do canhão central é **Che3**.',
  "**WXF notation** numbers the files from each player's right. The same move is **C2.5**: the cannon on file 2 moves across to file 5.":
    '**A notação WXF** numera as colunas a partir da direita de cada jogador. O mesmo lance é **C2.5**: o canhão da coluna 2 passa para a coluna 5.',
  '**Chinese notation** writes the WXF form in characters. The move list setting switches between all three.':
    '**A notação chinesa** escreve a forma WXF em caracteres chineses. A configuração da lista de lances alterna entre as três.',

  // A famous game
  'A famous game': 'Uma partida famosa',
  "A trap from a manual printed in 1632. Red gives up a horse; when Black takes it, Red's chariots and cannons pour through the gap and mate on move 13.":
    'Uma armadilha de um manual impresso em 1632. O Vermelho entrega um cavalo; quando o Preto o captura, os carros e canhões do Vermelho entram pela brecha e dão mate no lance 13.',
  'Sacrifice the Horse in 13': 'Sacrifício do cavalo, mate em 13',
  "For a first opening: Red's most common is the central cannon, aimed down the centre file, and Black's most common answer is the screen horses, both horses guarding the centre. [Central Cannon vs Screen Horses](/study/4KXXmLaG) collects model games.":
    'Para uma primeira abertura: a mais comum do Vermelho é o canhão central, apontado para a coluna do meio, e a resposta mais comum do Preto são os cavalos de proteção, os dois cavalos guardando o centro. [Canhão central contra cavalos de proteção](/study/4KXXmLaG) reúne partidas modelo.',

  // Common questions
  'Common questions': 'Perguntas frequentes',
  'How does each piece move in xiangqi?': 'Como cada peça se move no xadrez chinês?',
  'The general moves one point along a line and the advisor one point diagonally, both inside the palace. The elephant moves two points diagonally and never crosses the river. The horse moves one point along a line, then one diagonally outward, and is blocked if the first point is taken. The chariot moves any distance along a line. The cannon moves like a chariot but captures by jumping exactly one piece. The soldier moves one point forward, and sideways too once it has crossed the river.':
    'O general anda um ponto ao longo de uma linha e o conselheiro um ponto na diagonal, ambos dentro do palácio. O elefante anda dois pontos na diagonal e nunca atravessa o rio. O cavalo anda um ponto ao longo de uma linha e depois um na diagonal, para fora, e fica bloqueado se o primeiro ponto estiver ocupado. O carro anda qualquer distância ao longo de uma linha. O canhão se move como o carro, mas captura saltando exatamente uma peça. O soldado anda um ponto para a frente, e também para os lados depois de atravessar o rio.',
  'How big is a xiangqi board, and how many pieces are there?':
    'Qual é o tamanho do tabuleiro do xadrez chinês, e quantas peças existem?',
  '9 files by 10 ranks, 90 points, with pieces on the points. There are 32 pieces, 16 a side.':
    '9 colunas por 10 fileiras, 90 pontos, com as peças nos pontos. São 32 peças, 16 de cada lado.',
  'What can a soldier capture?': 'O que o soldado pode capturar?',
  'An enemy piece on a point it could move to: straight ahead, and after the river also left and right. Never backward or diagonally.':
    'Uma peça adversária num ponto para onde ele poderia andar: para a frente e, depois do rio, também para a esquerda e para a direita. Nunca para trás nem na diagonal.',
  'Can the general capture a soldier?': 'O general pode capturar um soldado?',
  'Yes, on an adjacent point along a line, as long as it stays in the palace and the move does not leave the generals facing each other.':
    'Sim, num ponto vizinho ao longo de uma linha, desde que continue no palácio e o lance não deixe os generais frente a frente.',
  'What is the flying general rule?': 'O que é a regra do general voador?',
  'The two generals may never face each other on an open file. The name comes from the idea that a general could fly down the file and capture the other. Any move that would leave them facing is illegal.':
    'Os dois generais nunca podem ficar frente a frente numa coluna aberta. O nome vem da ideia de que um general poderia voar pela coluna e capturar o outro. Qualquer lance que os deixe frente a frente é ilegal.',
  'Which xiangqi pieces are worth the most?': 'Quais peças do xadrez chinês valem mais?',
  'A common rule of thumb: chariot 9, cannon 4.5, horse 4, advisor 2, elephant 2, soldier 1 before the river and 2 after.':
    'Uma regra prática comum: carro 9, canhão 4,5, cavalo 4, conselheiro 2, elefante 2, soldado 1 antes do rio e 2 depois.',
  'How do you win at xiangqi?': 'Como se vence no xadrez chinês?',
  'Checkmate the general, or leave your opponent with no legal move: stalemate is a loss for the player who cannot move.':
    'Dando xeque-mate no general, ou deixando o adversário sem lance legal: o afogamento é derrota para quem não pode jogar.',
  'Is perpetual check allowed in xiangqi?': 'O xeque perpétuo é permitido no xadrez chinês?',
  'When was xiangqi invented?': 'Quando o xadrez chinês foi inventado?',
  'The modern game, with the cannon on the board, took shape in China during the Song dynasty (960 to 1279). Its ancestors run several centuries earlier. Its siblings are janggi in Korea and shogi in Japan, and it shares a more distant root with chess.':
    'O jogo moderno, com o canhão no tabuleiro, tomou forma na China durante a dinastia Song (960 a 1279). Seus antepassados são de vários séculos antes. Seus parentes próximos são o janggi, na Coreia, e o shogi, no Japão, e ele tem uma raiz mais distante em comum com o xadrez.',
  'What is the difference between xiangqi and chess?': 'Qual é a diferença entre o xadrez chinês e o xadrez?',
  'Pieces stand on the points of a 9 by 10 grid. A river splits the board and a palace confines the general and advisors. The cannon captures by jumping, the horse and elephant can be blocked, soldiers never promote, and stalemate loses.':
    'As peças ficam nos pontos de uma grade de 9 por 10. Um rio divide o tabuleiro e um palácio prende o general e os conselheiros. O canhão captura saltando, o cavalo e o elefante podem ser bloqueados, os soldados nunca são promovidos e o afogamento perde.',

  // Play on Mistboard
  'Play on Mistboard': 'Jogue xadrez chinês no Mistboard',
  'Play it here in English with no account: find an opponent, invite a friend, or take on eight bot levels, and every finished game gets a move-by-move review. Rated games need an account.':
    'Jogue aqui sem conta (a interface é em inglês): encontre um adversário, convide um amigo ou enfrente o computador em oito níveis, e toda partida terminada ganha uma análise lance a lance. Partidas valendo rating exigem conta.',
  'Find an opponent': 'Encontrar adversário',
  'Play vs computer': 'Jogar contra o computador',
  // The guide is an English article.
  'Guide to playing online': 'Guia para jogar online (em inglês)',

  // Diagram labels
  'STARTING POSITION': 'POSIÇÃO INICIAL',
  GENERAL: 'GENERAL',
  'FACING: FORBIDDEN': 'FRENTE A FRENTE: PROIBIDO',
  'SCREENED: ALLOWED': 'COM PEÇA NO MEIO: PERMITIDO',
  ADVISOR: 'CONSELHEIRO',
  'THE RIVER': 'O RIO',
  'THE EYE': 'O OLHO',
  'A HORSE MOVE': 'UM LANCE DE CAVALO',
  'THE HORSE ON C3': 'O CAVALO EM C3',
  UNOBSTRUCTED: 'LIVRE',
  'LEG BLOCKED': 'PERNA BLOQUEADA',
  CHARIOT: 'CARRO',
  MOVE: 'ANDA',
  CAPTURE: 'CAPTURA',
  'CAPTURES BY JUMPING': 'CAPTURA SALTANDO',
  'THE CANNON TAKES A HORSE': 'O CANHÃO CAPTURA UM CAVALO',
  'BEFORE THE RIVER': 'ANTES DO RIO',
  'ACROSS THE RIVER': 'DEPOIS DO RIO',
  'ON THE LAST RANK': 'NA ÚLTIMA FILEIRA',
};

export const regrasDoXadrezChinesArticle = deriveTranslation(xiangqiArticle, {
  slug: 'regras-do-xadrez-chines',
  sourceLang: 'pt',
  dict: REGRAS_DO_XADREZ_CHINES_PT,
  overrides: {
    kind: 'article',
    publisher: 'mistboard',
    game: 'xiangqi',
    publishedAt: '2026-12-05',
    // The source's 11-27 rewrite note describes an edit this page never had;
    // the repetition rule changes are ones it shares.
    updatedAt: '2026-12-30',
    updateNote:
      'Agora você só perde por xeque perpétuo ou perseguição perpétua no seu próprio lance: se o adversário fizer a terceira repetição, a partida continua.',
  },
});
