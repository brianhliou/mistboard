// Vietnamese translation of the xiangqi rules page, at its own slug.
//
// NOT a second article. xiangqi is the single structural source; this file is
// only the dictionary that turns its strings Vietnamese. Regenerate the English
// page and any new string appears here in English until a line is added below.
// See derived-translation.ts for the mechanism.
//
// The slug is the phrase Vietnamese players search, `luật cờ tướng` (with
// `cách chơi cờ tướng` and `học cờ tướng` in the title), rather than a /vi/
// prefix: the prefix belongs to interface locales and the language policy
// closes that set at en/zh-Hans/zh-Hant.
//
// kind: 'article' rather than the source's 'rules', for the reason luat-co-up
// gives: the /rules/<slug> surface is the variant's own rules page, and this is
// a translation of it that lives at /blog/luat-co-tuong.
//
// Machine-drafted 2026-11-30, not native-reviewed. Machine translation is the
// shipping standard (set 2026-08-29). Part of the four-week Vietnamese search
// test set 2026-11-30, dated into its own article slot.
//
// Beyond the strings articleStrings collects, the dictionary also covers the
// tldr, the list items, the table cells and the diagram labels, because
// deriveTranslation substitutes every string it meets.

import { deriveTranslation } from '../derived-translation.js';
import { xiangqiArticle } from './xiangqi.js';

export const LUAT_CO_TUONG_VI: Record<string, string> = {
  // Front matter
  'Xiangqi Rules': 'Luật cờ tướng',
  'Xiangqi Rules: How to Play Chinese Chess': 'Luật cờ tướng: cách chơi cờ tướng cho người mới học',
  'A river, a palace, and cannons that jump to capture.':
    'Một dòng sông, một cung tướng, và những con pháo nhảy qua ngòi để ăn quân.',
  'The rules of xiangqi for chess players: the palace and river, cannon screens, facing generals, perpetual check, notation, and a famous game to play through. Playable on Mistboard against the Pikafish engine or a friend.':
    'Luật cờ tướng đầy đủ cho người mới học: bàn cờ, cung và sông, cách đi của từng quân, pháo ăn qua ngòi, lộ mặt tướng, chiếu mãi, cách ghi nước đi, và một ván cờ nổi tiếng để xem lại. Chơi được trên Mistboard với engine Pikafish hoặc với bạn bè.',
  'Red moves first on a board of 9 files and 10 ranks. Generals and advisors stay in their palaces; elephants cannot cross the river.':
    'Bên Đỏ đi trước, trên bàn cờ 9 cột và 10 hàng. Tướng và sĩ ở yên trong cung; tượng không được qua sông.',
  'Cannons capture by jumping exactly one screen. Horses and elephants can be blocked; soldiers gain sideways movement after crossing the river.':
    'Pháo ăn quân bằng cách nhảy qua đúng một ngòi. Mã và tượng có thể bị cản; tốt được đi ngang sau khi qua sông.',
  'Checkmate wins, and a player with no legal move loses. Generals may never face each other on a clear file.':
    'Chiếu bí là thắng, và bên không còn nước đi hợp lệ thì thua. Hai tướng không bao giờ được đối mặt trên một cột trống.',
  'Players new to Xiangqi, and chess players who want to learn xiangqi and play it on Mistboard.':
    'Người mới học cờ tướng, và những ai muốn nắm chắc luật cờ tướng rồi chơi trên Mistboard.',
  'Xiangqi, also known as Chinese chess, is played by Red and Black on the points of a 9 by 10 board. Red moves first. The goal is to checkmate the enemy general.':
    'Cờ tướng là trò chơi của hai bên Đỏ và Đen, quân đặt trên các giao điểm của bàn cờ 9 x 10. Bên Đỏ đi trước. Mục tiêu là chiếu bí tướng đối phương.',

  // The board and setup
  'The board and setup': 'Bàn cờ và cách xếp quân',
  '**Pieces stand on points**, where the lines cross. The board has 9 files and 10 ranks.':
    '**Quân đứng trên giao điểm**, nơi các đường kẻ cắt nhau. Bàn cờ có 9 cột và 10 hàng.',
  '**The river splits the board in half.** Elephants never cross it; soldiers gain a sideways step once they do.':
    '**Dòng sông chia đôi bàn cờ.** Tượng không bao giờ qua sông; tốt qua sông rồi thì được đi ngang.',
  "**The palace is the 3 by 3 box** marked with diagonals on each side's back ranks. The general and advisors never leave it.":
    '**Cung là ô vuông 3 x 3** có hai đường chéo, ở các hàng cuối của mỗi bên. Tướng và sĩ không bao giờ ra khỏi cung.',
  '**Each side has 16 pieces:** one general, two advisors, two elephants, two horses, two chariots, two cannons and five soldiers.':
    '**Mỗi bên có 16 quân:** một tướng, hai sĩ, hai tượng, hai mã, hai xe, hai pháo và năm tốt.',
  '**The back rank holds, from edge to edge,** a chariot, horse, elephant, advisor, general, advisor, elephant, horse and chariot. The cannons stand two ranks ahead on the b and h files, and the soldiers one rank further on the a, c, e, g and i files.':
    '**Hàng cuối xếp từ mép này sang mép kia** xe, mã, tượng, sĩ, tướng, sĩ, tượng, mã và xe. Hai pháo đứng cách đó hai hàng, trên cột b và cột h, còn các tốt đứng thêm một hàng nữa, trên các cột a, c, e, g và i.',

  // The pieces
  'The pieces': 'Cách đi của các quân cờ',
  '**A piece captures by landing on an enemy piece.** No piece moves through an occupied point, except the cannon when it captures.':
    '**Quân ăn quân bằng cách đi vào điểm có quân đối phương.** Không quân nào được đi xuyên qua điểm đã có quân, trừ pháo khi ăn quân.',
  General: 'Tướng',
  '**The general moves one point along a line** and never leaves its palace.':
    '**Tướng đi một điểm theo đường thẳng** và không bao giờ ra khỏi cung.',
  '**The generals may never face each other** on a file with nothing between them. A move that opens that file is illegal, so a general guards the file in front of it like a chariot.':
    '**Hai tướng không bao giờ được đối mặt** trên một cột không có quân nào ở giữa. Nước đi làm trống cột đó là phạm luật, nên tướng khống chế cột trước mặt nó giống như một con xe.',
  Advisor: 'Sĩ',
  '**The advisor moves one point diagonally** and never leaves its palace, so it has only five points to stand on.':
    '**Sĩ đi chéo một điểm** và không bao giờ ra khỏi cung, nên sĩ chỉ có năm điểm để đứng.',
  Elephant: 'Tượng',
  "**The elephant moves exactly two points diagonally** and never crosses the river, so it has seven points on its own half. A piece on the point in between blocks the move; that point is called the elephant's eye.":
    '**Tượng đi chéo đúng hai điểm** và không bao giờ qua sông, nên tượng có bảy điểm trên nửa bàn cờ của mình. Một quân đứng ở điểm giữa sẽ cản nước đi đó; điểm này gọi là mắt tượng.',
  Horse: 'Mã',
  '**The horse moves one point along a line, then one point diagonally outward.** It moves like a chess knight, but it cannot jump.':
    '**Mã đi một điểm theo đường thẳng, rồi một điểm chéo ra ngoài.** Nước đi giống quân mã trong cờ vua, nhưng mã cờ tướng không nhảy qua quân được.',
  "**A piece on the first point blocks that move.** That point is called the horse's leg. At the start, the elephant beside each horse blocks its way toward the centre.":
    '**Một quân đứng ở điểm đầu tiên sẽ cản nước đi đó.** Điểm này gọi là chân mã. Lúc khai cuộc, con tượng bên cạnh mỗi mã cản đường mã đi vào trung tâm.',
  Chariot: 'Xe',
  '**The chariot moves any distance along a line**, like a chess rook. It is the strongest piece on the board.':
    '**Xe đi bao xa cũng được theo đường thẳng**, giống quân xe trong cờ vua. Đây là quân mạnh nhất trên bàn cờ.',
  Cannon: 'Pháo',
  '**The cannon moves like a chariot when it is not capturing.**': '**Khi không ăn quân, pháo đi giống như xe.**',
  '**To capture, the cannon jumps exactly one piece**, of either colour, and lands on the enemy piece beyond it. The piece it jumps is called the screen. Here the red cannon jumps the black cannon and takes the horse behind it.':
    '**Để ăn quân, pháo nhảy qua đúng một quân**, của bên nào cũng được, và đáp xuống quân đối phương phía sau. Quân bị nhảy qua gọi là ngòi. Ở đây pháo Đỏ nhảy qua pháo Đen và ăn con mã đứng sau.',
  Soldier: 'Tốt',
  '**The soldier moves one point straight forward and never backward**, and it captures the same way. Once it crosses the river it may also step one point sideways, and on the last rank it can only step sideways. It never promotes.':
    '**Tốt đi thẳng lên một điểm và không bao giờ đi lùi**, và ăn quân cũng theo cách đó. Khi đã qua sông, tốt được đi ngang một điểm, và ở hàng cuối thì tốt chỉ còn đi ngang được. Tốt không bao giờ phong cấp.',

  // Check, checkmate, and draws
  'Check, checkmate, and draws': 'Chiếu, chiếu bí và hòa cờ',
  '**Answer every check.** A move that leaves your own general attacked is illegal. A general can help mate from the far end of an open file, because the enemy general may not step onto that file.':
    '**Bị chiếu thì phải đỡ.** Nước đi để tướng của mình bị tấn công là phạm luật. Tướng có thể góp sức chiếu bí từ đầu kia của một cột trống, vì tướng đối phương không được bước sang cột đó.',
  When: 'Khi',
  Result: 'Kết quả',
  'You have no legal move and are in check': 'Bạn không còn nước đi hợp lệ và đang bị chiếu',
  'Checkmate: you lose.': 'Chiếu bí: bạn thua.',
  'You have no legal move and are not in check': 'Bạn không còn nước đi hợp lệ và không bị chiếu',
  'Stalemate: you lose too.': 'Hết nước đi: bạn cũng thua.',
  'The same position, with the same side to move, comes a third time':
    'Cùng một thế cờ, cùng một bên đến lượt đi, lặp lại lần thứ ba',
  '120 plies (60 moves each) pass without a capture': '120 nước đơn (mỗi bên 60 nước) trôi qua mà không có quân nào bị ăn',
  'Draw.': 'Hòa.',
  // WXF chase rule (2026-12-15), machine-drafted, not native-reviewed.
  'The game usually ends, as a loss or a draw: see Repetition below.':
    'Ván cờ thường kết thúc, thua hoặc hòa: xem phần Lặp lại thế cờ bên dưới.',
  'Repetition':
    'Lặp lại thế cờ',
  '**The game ends when the same position, with the same side to move, comes a third time.** Who loses, if anyone, depends on what each side did on its moves between the first time and the third. You lose this way only on your own move: if your opponent makes the third repetition, the game goes on, and you lose by repeating again.':
    '**Ván cờ kết thúc khi cùng một thế cờ, cùng một bên đến lượt đi, xuất hiện lần thứ ba.** Có bên nào thua hay không tùy vào việc mỗi bên đã đi những nước gì từ lần thứ nhất đến lần thứ ba. Bạn chỉ thua theo cách này ở nước đi của chính mình: nếu đối thủ là người tạo ra lần lặp thứ ba, ván cờ tiếp tục, và bạn thua khi lặp lại thêm lần nữa.',
  '**A player who gave check on every one of those moves loses.** This is perpetual check.':
    '**Bên nào chiếu ở mọi nước trong số đó thì thua.** Đây là chiếu mãi.',
  '**A player who chased the same piece on every one of those moves loses.** To chase a piece is to threaten to capture it on the next move. This is perpetual chase.':
    '**Bên nào đuổi bắt cùng một quân ở mọi nước trong số đó thì thua.** Đuổi bắt một quân là dọa ăn quân đó ở nước tiếp theo. Đây là đuổi bắt mãi.',
  '**Only an unprotected piece can be chased**, with exceptions: a horse or cannon chases a chariot even when the chariot is protected, and so does an advisor or elephant that threatens a chariot, horse or cannon.':
    '**Chỉ quân không được bảo vệ mới bị tính là bị đuổi bắt**, trừ một số trường hợp: mã hoặc pháo đuổi xe vẫn tính là đuổi bắt dù xe được bảo vệ, và sĩ hoặc tượng dọa xe, mã hoặc pháo cũng vậy.',
  '**Generals and soldiers never chase.** A soldier that has not crossed the river cannot be chased, and two pieces of the same kind that attack each other do not chase.':
    '**Tướng và tốt không bao giờ tính là đuổi bắt.** Tốt chưa qua sông không bị tính là bị đuổi bắt, và hai quân cùng loại tấn công nhau thì không tính là đuổi bắt.',
  '**Check counts before chase.** A move that gives check, or that answers one, is never a chase. A player who checked on every move loses even if the other chased. If both checked, or both chased, or neither did, it is a draw.':
    '**Chiếu được xét trước đuổi bắt.** Nước chiếu, hoặc nước đỡ chiếu, không bao giờ là đuổi bắt. Bên chiếu ở mọi nước thì thua, dù bên kia đuổi bắt. Nếu cả hai cùng chiếu, cùng đuổi bắt, hoặc không bên nào làm vậy, thì hòa.',
  '**Mistboard asks before you play a move that would lose this way.** The question follows your setting for confirming game-ending actions.':
    '**Mistboard sẽ hỏi lại trước khi bạn đi một nước thua theo cách này.** Việc hỏi lại theo cài đặt xác nhận các thao tác kết thúc ván của bạn.',
  'Older games':
    'Các ván cũ',
  'Games started before 15 December 2026 judge only perpetual check, so a repeated chase there is a draw. In games started before 31 December 2026, you also lose when your opponent makes the third repetition. Games started before the 120-ply limit keep their 60-ply limit.':
    'Các ván bắt đầu trước ngày 15 tháng 12 năm 2026 chỉ xét chiếu mãi, nên ở những ván đó đuổi bắt lặp lại được tính là hòa. Ở các ván bắt đầu trước ngày 31 tháng 12 năm 2026, bạn cũng thua khi đối thủ tạo ra lần lặp thứ ba. Các ván bắt đầu trước khi có giới hạn 120 nước đơn vẫn giữ giới hạn 60 nước đơn cũ.',
  '**Perpetual check loses** for the side giving it, where chess would call it a draw. So does chasing one piece forever.':
    '**Chiếu mãi là thua** với bên chiếu, trong khi cờ vua tính là hòa. Đuổi bắt mãi một quân cũng vậy.',
  'No. A side that gives check on every move and repeats the position a third time loses. A side that chased the same piece on every move loses the same way. Otherwise it is a draw.':
    'Không. Bên nào chiếu ở mọi nước và lặp lại thế cờ lần thứ ba thì thua. Bên nào đuổi bắt cùng một quân ở mọi nước cũng thua như vậy. Các trường hợp còn lại là hòa.',

  // For chess players
  'For chess players': 'Dành cho người chơi cờ vua',
  '**Stalemate loses** for the player who cannot move. It is no escape from a lost game.':
    '**Hết nước đi là thua** với bên không còn nước đi. Đó không phải lối thoát khỏi một ván thua.',
  '**The generals may not face each other**, so a piece standing between them may be pinned there.':
    '**Hai tướng không được đối mặt**, nên quân đứng giữa hai tướng có thể bị ghim tại chỗ.',
  '**A piece between an enemy cannon and your general** is a screen: the cannon then gives check.':
    '**Một quân đứng giữa pháo đối phương và tướng của bạn** là ngòi: khi đó pháo chiếu tướng.',
  '**Horses and elephants can be blocked.** Check the leg and the eye before you plan a move.':
    '**Mã và tượng có thể bị cản.** Hãy xem chân mã và mắt tượng trước khi tính nước.',
  '**Soldiers capture straight ahead, never diagonally, and never promote.**':
    '**Tốt ăn thẳng phía trước, không bao giờ ăn chéo, và không bao giờ phong cấp.**',
  '**There is no castling and no double first step.**': '**Không có nhập thành, và tốt không được đi hai bước ở nước đầu.**',

  // Reading xiangqi moves
  'Reading xiangqi moves': 'Cách đọc nước đi cờ tướng',
  "**Algebraic notation is the default here outside Chinese.** Files run a to i from Red's left and ranks 1 to 10 from Red's side, so the central cannon opening is **Che3**.":
    '**Ký hiệu đại số là mặc định ở đây, trừ giao diện tiếng Trung.** Các cột đi từ a đến i tính từ bên trái của Đỏ, các hàng từ 1 đến 10 tính từ phía Đỏ, nên khai cuộc pháo đầu được ghi là **Che3**.',
  "**WXF notation** numbers the files from each player's right. The same move is **C2.5**: the cannon on file 2 moves across to file 5.":
    '**Ký hiệu WXF** đánh số cột từ bên phải của mỗi người chơi. Cùng nước đi đó được ghi là **C2.5**: pháo ở cột 2 bình sang cột 5.',
  '**Chinese notation** writes the WXF form in characters. The move list setting switches between all three.':
    '**Ký hiệu chữ Hán** viết dạng WXF bằng chữ Hán (như 炮二平五, pháo hai bình năm). Phần cài đặt danh sách nước đi cho phép chuyển qua lại giữa cả ba cách ghi.',

  // A famous game
  'A famous game': 'Một ván cờ nổi tiếng',
  "A trap from a manual printed in 1632. Red gives up a horse; when Black takes it, Red's chariots and cannons pour through the gap and mate on move 13.":
    'Một cái bẫy từ cuốn cờ phổ in năm 1632. Đỏ thí một con mã; khi Đen ăn mã, xe và pháo của Đỏ tràn qua khoảng trống và chiếu bí ở nước 13.',
  'Sacrifice the Horse in 13': 'Thí mã, chiếu bí sau 13 nước',
  "For a first opening: Red's most common is the central cannon, aimed down the centre file, and Black's most common answer is the screen horses, both horses guarding the centre. [Central Cannon vs Screen Horses](/study/4KXXmLaG) collects model games.":
    'Khai cuộc đầu tiên nên học: nước phổ biến nhất của Đỏ là pháo đầu, nhắm thẳng xuống cột giữa, và cách đáp phổ biến nhất của Đen là bình phong mã, hai mã cùng giữ trung lộ. [Pháo đầu đối bình phong mã](/study/4KXXmLaG) tập hợp các ván mẫu.',

  // Common questions
  'Common questions': 'Câu hỏi thường gặp',
  'How does each piece move in xiangqi?': 'Từng quân trong cờ tướng đi như thế nào?',
  'The general moves one point along a line and the advisor one point diagonally, both inside the palace. The elephant moves two points diagonally and never crosses the river. The horse moves one point along a line, then one diagonally outward, and is blocked if the first point is taken. The chariot moves any distance along a line. The cannon moves like a chariot but captures by jumping exactly one piece. The soldier moves one point forward, and sideways too once it has crossed the river.':
    'Tướng đi một điểm theo đường thẳng, sĩ đi chéo một điểm, cả hai đều ở trong cung. Tượng đi chéo hai điểm và không bao giờ qua sông. Mã đi một điểm theo đường thẳng rồi một điểm chéo ra ngoài, và bị cản nếu điểm đầu tiên có quân. Xe đi bao xa cũng được theo đường thẳng. Pháo đi như xe nhưng ăn quân bằng cách nhảy qua đúng một quân. Tốt đi lên một điểm, và qua sông rồi thì được đi ngang.',
  'How big is a xiangqi board, and how many pieces are there?': 'Bàn cờ tướng lớn bao nhiêu, và có bao nhiêu quân?',
  '9 files by 10 ranks, 90 points, with pieces on the points. There are 32 pieces, 16 a side.':
    '9 cột và 10 hàng, tổng cộng 90 giao điểm, quân đặt trên các giao điểm. Có 32 quân, mỗi bên 16 quân.',
  'What can a soldier capture?': 'Tốt ăn được những quân nào?',
  'An enemy piece on a point it could move to: straight ahead, and after the river also left and right. Never backward or diagonally.':
    'Quân đối phương ở điểm mà tốt có thể đi tới: thẳng phía trước, và sau khi qua sông thì cả bên trái lẫn bên phải. Không bao giờ ăn lùi hay ăn chéo.',
  'Can the general capture a soldier?': 'Tướng có ăn được tốt không?',
  'Yes, on an adjacent point along a line, as long as it stays in the palace and the move does not leave the generals facing each other.':
    'Có, nếu tốt ở điểm kề bên theo đường thẳng, miễn là tướng vẫn ở trong cung và nước đi không làm hai tướng đối mặt nhau.',
  'What is the flying general rule?': 'Luật lộ mặt tướng là gì?',
  'The two generals may never face each other on an open file. The name comes from the idea that a general could fly down the file and capture the other. Any move that would leave them facing is illegal.':
    'Hai tướng không bao giờ được đối mặt trên một cột trống. Tên gọi trong tiếng Trung, phi tướng (飛將), đến từ hình ảnh một tướng có thể bay dọc cột để ăn tướng kia. Mọi nước đi khiến hai tướng đối mặt đều phạm luật.',
  'Which xiangqi pieces are worth the most?': 'Quân nào trong cờ tướng có giá trị cao nhất?',
  'A common rule of thumb: chariot 9, cannon 4.5, horse 4, advisor 2, elephant 2, soldier 1 before the river and 2 after.':
    'Một cách tính phổ biến: xe 9, pháo 4,5, mã 4, sĩ 2, tượng 2, tốt 1 trước khi qua sông và 2 sau khi qua sông.',
  'How do you win at xiangqi?': 'Làm sao để thắng một ván cờ tướng?',
  'Checkmate the general, or leave your opponent with no legal move: stalemate is a loss for the player who cannot move.':
    'Chiếu bí tướng đối phương, hoặc khiến đối phương không còn nước đi hợp lệ: hết nước đi là thua với bên không đi được.',
  'Is perpetual check allowed in xiangqi?': 'Cờ tướng có cho phép chiếu mãi không?',
  'When was xiangqi invented?': 'Cờ tướng ra đời từ khi nào?',
  'The modern game, with the cannon on the board, took shape in China during the Song dynasty (960 to 1279). Its ancestors run several centuries earlier. Its siblings are janggi in Korea and shogi in Japan, and it shares a more distant root with chess.':
    'Cờ tướng hiện đại, có quân pháo trên bàn cờ, hình thành ở Trung Quốc vào thời nhà Tống (960 đến 1279). Các trò chơi tiền thân của nó còn có từ nhiều thế kỷ trước đó. Anh em gần của cờ tướng là janggi ở Hàn Quốc và shogi ở Nhật Bản, và nó có chung một nguồn gốc xa hơn với cờ vua.',
  'What is the difference between xiangqi and chess?': 'Cờ tướng khác cờ vua ở những điểm nào?',
  'Pieces stand on the points of a 9 by 10 grid. A river splits the board and a palace confines the general and advisors. The cannon captures by jumping, the horse and elephant can be blocked, soldiers never promote, and stalemate loses.':
    'Quân đứng trên giao điểm của lưới 9 x 10. Một dòng sông chia đôi bàn cờ, và cung giữ tướng cùng sĩ ở bên trong. Pháo ăn quân bằng cách nhảy qua ngòi, mã và tượng có thể bị cản, tốt không bao giờ phong cấp, và hết nước đi là thua.',

  // Play on Mistboard
  'Play on Mistboard': 'Chơi cờ tướng trên Mistboard',
  'Play it here in English with no account: find an opponent, invite a friend, or take on eight bot levels, and every finished game gets a move-by-move review. Rated games need an account.':
    'Chơi ngay tại đây, không cần tài khoản (giao diện bằng tiếng Anh): tìm đối thủ, mời bạn bè, hoặc đấu với máy ở tám cấp độ, và mỗi ván cờ kết thúc đều được phân tích từng nước. Ván tính điểm xếp hạng cần có tài khoản.',
  'Find an opponent': 'Tìm đối thủ',
  'Play vs computer': 'Chơi với máy',
  // The guide is an English article.
  'Guide to playing online': 'Hướng dẫn chơi trực tuyến (tiếng Anh)',

  // Diagram labels
  'STARTING POSITION': 'THẾ CỜ BAN ĐẦU',
  GENERAL: 'TƯỚNG',
  'FACING: FORBIDDEN': 'ĐỐI MẶT: CẤM',
  'SCREENED: ALLOWED': 'CÓ QUÂN CHẮN: ĐƯỢC',
  ADVISOR: 'SĨ',
  'THE RIVER': 'SÔNG',
  'THE EYE': 'MẮT TƯỢNG',
  'A HORSE MOVE': 'MỘT NƯỚC MÃ',
  'THE HORSE ON C3': 'MÃ Ở C3',
  UNOBSTRUCTED: 'KHÔNG BỊ CẢN',
  'LEG BLOCKED': 'BỊ CẢN CHÂN',
  CHARIOT: 'XE',
  MOVE: 'ĐI',
  CAPTURE: 'ĂN',
  'CAPTURES BY JUMPING': 'ĂN QUA NGÒI',
  'THE CANNON TAKES A HORSE': 'PHÁO ĂN MÃ',
  'BEFORE THE RIVER': 'CHƯA QUA SÔNG',
  'ACROSS THE RIVER': 'ĐÃ QUA SÔNG',
  'ON THE LAST RANK': 'Ở HÀNG CUỐI',
};

export const luatCoTuongArticle = deriveTranslation(xiangqiArticle, {
  slug: 'luat-co-tuong',
  sourceLang: 'vi',
  dict: LUAT_CO_TUONG_VI,
  overrides: {
    kind: 'article',
    publisher: 'mistboard',
    game: 'xiangqi',
    publishedAt: '2026-12-01',
    // The source's 11-27 rewrite note describes an edit this page never had;
    // the repetition rule changes are ones it shares.
    updatedAt: '2026-12-30',
    updateNote:
      'Nay bạn chỉ thua vì chiếu mãi hoặc đuổi bắt mãi ở nước đi của chính mình: nếu đối thủ tạo ra lần lặp thứ ba, ván cờ tiếp tục.',
  },
});
