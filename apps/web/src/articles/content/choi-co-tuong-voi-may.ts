// Vietnamese translation of the Pikafish page, at its own slug.
//
// NOT a second article: pikafish is the single structural source and this file
// is only the dictionary that turns its strings Vietnamese (derived-translation.ts;
// co-up.ts is the same arrangement over jieqi-platform). Add a section to the
// English page and it appears here in English until a line is added below.
//
// The slug and the title are the search, not the engine's name: "chơi cờ tướng
// với máy" (play xiangqi against the computer) is the head of the Vietnamese
// vs-computer tree in the 2026-09-20 demand read, 100K-1M searches a month on
// "cờ tướng online", PlayOK and app stores on top. The Pikafish page is already
// that page (one click into the strongest engine, an eight-level ladder below
// it), so the Vietnamese copy leads with the search and keeps Pikafish as the
// subject. Vietnamese is a content language, so the slug carries no /vi/ prefix
// (language_policy_settled; the URL is permanent).
//
// Two non-prose entries point jieqi links at the Vietnamese pages, because
// sending a Vietnamese reader to English rules is the leak this exists to close.
//
// This copy has NOT had a native read. It ships on the standard set 2026-08-29:
// a translation does not wait for a read that is not coming. It inherits its
// status from pikafish, so the pair publishes together.

import { deriveTranslation } from '../derived-translation.js';
import { pikafishArticle } from './pikafish.js';

export const CHOI_CO_TUONG_VOI_MAY_VI: Record<string, string> = {
  'Pikafish on Mistboard': 'Chơi cờ tướng với máy: Pikafish trên Mistboard',
  'Added links to the easier levels and the analysis board at the top, and a section on downloading Pikafish and its licence.':
    'Thêm liên kết tới các cấp dễ hơn và bàn phân tích ở đầu trang, cùng một mục về cách tải Pikafish và giấy phép của nó.',
  'Play Pikafish Online: Free Xiangqi Engine, No Download':
    'Chơi cờ tướng với máy online miễn phí, không cần tải về',
  'Play Pikafish free in your browser, with no account and nothing to install. Set up a position or import a game, and Pikafish shows its evaluation and best line. Eight easier levels sit below it, and the official project is linked for the download.':
    'Chơi cờ tướng với máy miễn phí ngay trên trình duyệt, đối thủ là Pikafish, không cần tài khoản, không cần cài đặt. Bày thế cờ hoặc nhập ván đấu, Pikafish sẽ cho điểm đánh giá và nước đi tốt nhất. Bên dưới có tám cấp dễ hơn, và trang có liên kết tới dự án chính thức để tải engine.',
  'For an easier game, start lower on the Fairy-Stockfish ladder: [level 1](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-1), [level 4](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-4) or [level 8](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-8), or any level from the [play menu](/?play=computer&gameSpecId=xiangqi).':
    'Muốn ván dễ hơn, hãy bắt đầu ở cấp thấp của thang Fairy-Stockfish: [cấp 1](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-1), [cấp 4](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-4) hoặc [cấp 8](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-8), hoặc chọn bất kỳ cấp nào trong [menu chơi](/?play=computer&gameSpecId=xiangqi).',
  "On the [analysis board](/analysis/xiangqi), paste a FEN or a game record, or set up a position in the [board editor](/editor/xiangqi), then switch on the engine to see Pikafish's evaluation and best lines.":
    'Trên [bàn phân tích](/analysis/xiangqi), dán FEN hoặc biên bản ván cờ, hoặc bày thế cờ trong [trình chỉnh bàn cờ](/editor/xiangqi), rồi bật engine để xem điểm đánh giá và các nước đi tốt nhất của Pikafish.',
  'Download and source': 'Tải về và mã nguồn',
  'To run Pikafish on your own computer, download a release from the [official Pikafish project](https://github.com/official-pikafish/Pikafish), which also has the source code and setup instructions. Its home page is [pikafish.com](https://pikafish.com/).':
    'Muốn chạy Pikafish trên máy của bạn, hãy tải bản phát hành từ [dự án Pikafish chính thức](https://github.com/official-pikafish/Pikafish), nơi cũng có mã nguồn và hướng dẫn cài đặt. Trang chủ của dự án là [pikafish.com](https://pikafish.com/).',
  'Pikafish is free software under GPL-3.0. Mistboard runs it with the CC0 xiangqi net from [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE), and the [source page](/source) credits each engine the site runs, with its licence and source code.':
    'Pikafish là phần mềm tự do theo giấy phép GPL-3.0. Mistboard chạy Pikafish với mạng cờ tướng CC0 của [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE), và [trang mã nguồn](/source) ghi nhận từng engine mà trang web sử dụng, kèm giấy phép và mã nguồn.',
  'Xiangqi players looking for somewhere to play or analyze with Pikafish.':
    'Người chơi cờ tướng muốn chơi với máy hoặc phân tích ván cờ bằng Pikafish.',
  'Pikafish is an open-source xiangqi engine built from Stockfish. Play against it or analyze a position in your browser, free and without an account.':
    'Pikafish là engine cờ tướng mã nguồn mở phát triển từ Stockfish. Chơi với máy hoặc phân tích thế cờ ngay trên trình duyệt, miễn phí và không cần tài khoản.',
  'Want to download the engine? Visit the [official Pikafish project](https://github.com/official-pikafish/Pikafish) for releases, source code and setup instructions. Browser analysis loads an 11 MB net on first use.':
    'Muốn tải engine về máy? Xem các bản phát hành, mã nguồn và hướng dẫn cài đặt tại [dự án Pikafish chính thức](https://github.com/official-pikafish/Pikafish). Phân tích trên trình duyệt tải mạng 11 MB ở lần dùng đầu tiên.',
  'Analyze with Pikafish':
    'Phân tích bằng Pikafish',
  'Can I analyze with Pikafish online?':
    'Có thể phân tích bằng Pikafish online không?',
  'Yes. Open the analysis board, enter a position or import a game, and switch on the engine. Pikafish runs in your browser; its 11 MB net loads on first use.':
    'Có. Mở bàn phân tích, nhập thế cờ hoặc nhập ván đấu rồi bật engine. Pikafish chạy trong trình duyệt; mạng 11 MB được tải ở lần dùng đầu tiên.',
  'Play Pikafish': 'Chơi với Pikafish',
  'Play Pikafish at jieqi': 'Chơi cờ úp với Pikafish',
  'Play against Pikafish': 'Chơi với Pikafish',
  'One click starts a game. You get a colour, a clock, and Pikafish on the other side, searching three million positions a move.':
    'Một cú nhấp là bắt đầu ván. Bạn được chia một bên, một đồng hồ, và Pikafish ngồi phía bên kia, tính ba triệu thế cờ cho mỗi nước.',
  'Three million positions a move is a lot. Below Pikafish sits an eight-level ladder of Fairy-Stockfish bots, level 1 for someone who learned the moves this week, level 8 close to the top. Every level has a measured rating from playing the others, anchored at 1500 to an engine that picks random legal moves.':
    'Ba triệu thế cờ mỗi nước là rất mạnh. Bên dưới Pikafish có tám cấp độ máy Fairy-Stockfish: cấp 1 dành cho người mới học cách đi quân tuần này, cấp 8 gần với đỉnh. Mỗi cấp có một chỉ số sức mạnh đo được qua các ván đấu với nhau, lấy mốc 1500 là một engine chỉ đi nước hợp lệ ngẫu nhiên.',
  'Measured September 2026 from engine-versus-engine games on the site. Pikafish at three million positions a move, rated before it moved to the CC0 net in November.':
    'Đo vào tháng 9 năm 2026 qua các ván máy đấu máy trên trang. Pikafish tính ba triệu thế cờ mỗi nước, được xếp hạng trước khi chuyển sang mạng CC0 vào tháng 11.',
  'Pick one from the [play menu](/?play=computer&gameSpecId=xiangqi), win a few games there, and move up.':
    'Chọn một cấp trong [menu chơi](/?play=computer&gameSpecId=xiangqi), thắng vài ván ở đó, rồi lên cấp tiếp theo.',
  // The ladder table: its cells sit outside the readable fields the coverage
  // check walks, so they are listed by hand.
  Opponent: 'Đối thủ',
  'Rating on the ladder': 'Chỉ số sức mạnh',
  'Fairy-Stockfish level 1': 'Fairy-Stockfish cấp 1',
  'Fairy-Stockfish level 4': 'Fairy-Stockfish cấp 4',
  'Fairy-Stockfish level 8': 'Fairy-Stockfish cấp 8',
  'Pikafish at jieqi': 'Pikafish chơi cờ úp',
  '[Jieqi](/rules/jieqi) is xiangqi with every piece face-down. The engine here is PikaJieQi, [our build of Pikafish for the hidden game](https://github.com/brianhliou/pikafish-jieqi-wasm), and it gets the same face-down board you do: a test fails the build if a piece identity ever leaks into what it is sent. [Jieqi on Mistboard](/blog/jieqi-platform) covers the rest.':
    '[Cờ úp](/blog/luat-co-up) là cờ tướng với mọi quân đều úp mặt xuống. Engine ở đây là PikaJieQi, [bản Pikafish chúng tôi dựng cho cờ úp](https://github.com/brianhliou/pikafish-jieqi-wasm), và nó nhận đúng bàn cờ đã úp như bạn thấy: có một bài kiểm thử làm hỏng bản dựng nếu thân phận của một quân lọt vào dữ liệu gửi cho nó. [Cờ úp trên Mistboard](/blog/co-up) nói phần còn lại.',
  'Game review, built for xiangqi and for flip games':
    'Xem lại ván đấu, làm riêng cho cờ tướng và các loại cờ lật quân',
  'Every finished xiangqi game on the site can be sent for review. Pikafish runs over it on the server, and the move list shows where the evaluation moved, what it preferred instead, and which moves lost the game. The post-game review chess players are used to, for xiangqi.':
    'Mọi ván cờ tướng đã xong trên trang đều có thể gửi đi phân tích. Pikafish chạy qua ván đó trên máy chủ, và danh sách nước đi cho thấy đánh giá thay đổi ở đâu, engine muốn đi nước nào thay vào đó, và nước nào làm thua ván. Kiểu xem lại sau ván mà người chơi cờ vua đã quen, nay cho cờ tướng.',
  'For banqi, jieqi and flip jungle the review does something no chess review needs: it prices every flip, so you see what you chose apart from what you drew. [Separating skill from luck](/blog/skill-vs-luck) explains how.':
    'Với cờ lật, cờ úp và cờ thú lật, phần phân tích làm một việc mà cờ vua không cần: nó định giá từng lần lật quân, để bạn thấy phần mình chọn tách khỏi phần mình lật trúng. [Tách kỹ năng khỏi may rủi](/blog/skill-vs-luck) giải thích cách làm.',
  'The [analysis board](/analysis/xiangqi) is for a position you set up yourself. It runs Pikafish in your browser, so nothing you analyze leaves your machine. The net is 11 MB and downloads once.':
    '[Bàn phân tích](/analysis/xiangqi) dành cho thế cờ bạn tự xếp. Nó chạy Pikafish ngay trong trình duyệt, nên không có gì bạn phân tích rời khỏi máy của bạn. Mạng nặng 11 MB và chỉ tải một lần.',
  Questions: 'Câu hỏi thường gặp',
  'Can I play Pikafish online?': 'Có thể chơi cờ tướng với máy online không?',
  'Yes. Open Play Pikafish to start a game in your browser. The play menu also offers eight easier Fairy-Stockfish levels.':
    'Mở Chơi với Pikafish để bắt đầu ván trên trình duyệt. Menu chơi còn có tám cấp Fairy-Stockfish dễ hơn.',
  'Is it free?': 'Có miễn phí không?',
  'Yes. Playing, the ladder, jieqi, game review and the analysis board are all free. An account is optional.':
    'Có. Chơi cờ, tám cấp độ, cờ úp, xem lại ván đấu và bàn phân tích đều miễn phí. Tài khoản là không bắt buộc.',
  'Where can I download Pikafish?':
    'Tải Pikafish ở đâu?',
  "For the engine itself, use the official Pikafish project for releases, source code and setup instructions. The download includes Pikafish's own net, which is stronger than the free CC0 net Mistboard runs. To play or analyze on Mistboard, open your browser without installing an app.":
    'Xem bản phát hành, mã nguồn và hướng dẫn cài đặt engine tại dự án Pikafish chính thức. Bản tải có kèm mạng riêng của Pikafish, mạnh hơn mạng CC0 miễn phí mà Mistboard dùng. Để chơi hoặc phân tích trên Mistboard, chỉ cần mở trình duyệt, không phải cài ứng dụng.',
  'How strong is it?': 'Máy mạnh đến mức nào?',
  'The Pikafish bot searches three million positions a move, about four seconds, on the server. That is beyond any human. The ladder above it goes down to a level a beginner can beat.':
    'Pikafish tính ba triệu thế cờ mỗi nước, khoảng bốn giây, trên máy chủ. Mức đó vượt xa mọi người chơi. Các cấp độ bên dưới đi xuống tới mức người mới chơi cũng thắng được.',
  'Does the jieqi engine see my hidden pieces?': 'Engine cờ úp có nhìn thấy quân úp của tôi không?',
  'No. It receives the same face-down board you see, and the deal is known to nobody, not you, not the engine, not your opponent.':
    'Không. Nó nhận đúng bàn cờ đã úp như bạn thấy, và lần xáo quân không ai biết: không phải bạn, không phải engine, không phải đối thủ.',

  // The 2026-11-29 rewrite: both rating ladders, the two engine games and the
  // longer questions list.
  'Pikafish is an open-source xiangqi engine built from Stockfish. Play it or analyze a position in your browser, free and without an account.':
    'Pikafish là engine cờ tướng mã nguồn mở phát triển từ Stockfish. Chơi với máy hoặc phân tích thế cờ ngay trên trình duyệt, miễn phí và không cần tài khoản.',
  'For an easier game, start on Fairy-Stockfish [level 1](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-1), [level 4](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-4) or [level 8](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-8), or pick any level from the [play menu](/?play=computer&gameSpecId=xiangqi).':
    'Muốn ván dễ hơn, hãy bắt đầu với Fairy-Stockfish [cấp 1](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-1), [cấp 4](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-4) hoặc [cấp 8](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-8), hoặc chọn bất kỳ cấp nào trong [menu chơi](/?play=computer&gameSpecId=xiangqi).',
  'On the [analysis board](/analysis/xiangqi), paste a FEN or game record, or arrange a position in the [board editor](/editor/xiangqi). Browser analysis loads an 11 MB net once. For the standalone engine, download a release from the [official Pikafish project](https://github.com/official-pikafish/Pikafish).':
    'Trên [bàn phân tích](/analysis/xiangqi), dán FEN hoặc biên bản ván cờ, hoặc bày thế cờ trong [trình chỉnh bàn cờ](/editor/xiangqi). Phân tích trên trình duyệt chỉ tải mạng 11 MB một lần. Muốn có engine chạy riêng trên máy, hãy tải bản phát hành từ [dự án Pikafish chính thức](https://github.com/official-pikafish/Pikafish).',
  'On the server, Pikafish searches three million positions a move. Below it sit eight Fairy-Stockfish levels, from 1637 at Level 1 up to 2304 at Level 8 (NNUE, one million nodes). Every rating comes from engine-versus-engine matches on Mistboard, anchored at 1500 to random legal moves.':
    'Trên máy chủ, Pikafish tính ba triệu thế cờ cho mỗi nước. Bên dưới là tám cấp Fairy-Stockfish, từ 1637 ở cấp 1 đến 2304 ở cấp 8 (NNUE, một triệu nút). Mọi hệ số đều lấy từ các trận máy đấu máy trên Mistboard, với mốc 1500 là đi nước hợp lệ ngẫu nhiên.',
  'Teal bars: Fairy-Stockfish Levels 1 to 8. Amber bar: Pikafish. Whiskers mark rating uncertainty.':
    'Cột xanh: Fairy-Stockfish cấp 1 đến 8. Cột cam: Pikafish. Vạch sai số cho biết độ bất định của hệ số.',
  'Measured September 2026, with Level 2 measured again in December (anchor: random legal moves = 1500). Pikafish was rated at 3M nodes before moving to the CC0 net in November 2026.':
    'Đo tháng 9 năm 2026, riêng cấp 2 được đo lại vào tháng 12 (mốc: nước đi hợp lệ ngẫu nhiên = 1500). Pikafish được đo ở 3 triệu nút trước khi chuyển sang mạng CC0 vào tháng 11 năm 2026.',
  'Fairy-Stockfish Level 8 vs. Pikafish': 'Fairy-Stockfish cấp 8 đấu Pikafish',
  'Pikafish (Red, 3M nodes) against Fairy-Stockfish Level 8 (Black, 1M nodes) at their live Mistboard settings, both on the CC0 xiangqi net, from a Same-Direction Cannon opening. Black slips on move 21 and Red mates on ply 111; both engines evaluated every position.':
    'Pikafish (Đỏ, 3 triệu nút) đấu Fairy-Stockfish cấp 8 (Đen, 1 triệu nút) theo đúng thiết lập đang chạy trên Mistboard, cả hai dùng mạng cờ tướng CC0, từ khai cuộc Thuận pháo. Đen đi sai ở nước 21 và Đỏ chiếu hết ở nửa nước thứ 111; cả hai engine đều đánh giá mọi thế cờ.',
  'Xiangqi study: Pikafish vs Fairy-Stockfish Level 8':
    'Ván mẫu cờ tướng: Pikafish đấu Fairy-Stockfish cấp 8',
  'Teal line: Fairy-Stockfish Level 8. Amber line: Pikafish.':
    'Đường xanh: Fairy-Stockfish cấp 8. Đường cam: Pikafish.',
  '[Jieqi](/rules/jieqi) is xiangqi with every piece except the generals placed face-down. Mistboard runs [PikaJieQi](https://github.com/brianhliou/pikafish-jieqi-wasm) across eight measured levels, with [jqe](/blog/jqe) and [AB-JChess](/blog/ab-jchess) above it. The engine receives only the public face-down board; a build test fails if a hidden piece ever leaks into its payload. [Jieqi on Mistboard](/blog/jieqi-platform) covers the rest.':
    '[Cờ úp](/blog/luat-co-up) là cờ tướng với mọi quân trừ tướng đều úp mặt xuống. Mistboard chạy [PikaJieQi](https://github.com/brianhliou/pikafish-jieqi-wasm) ở tám cấp đã đo, với [jqe](/blog/jqe) và [AB-JChess](/blog/ab-jchess) mạnh hơn nó. Engine chỉ nhận bàn cờ úp công khai; một bài kiểm tra khi build sẽ thất bại nếu một quân úp lọt vào dữ liệu gửi cho nó. [Cờ úp trên Mistboard](/blog/co-up) nói phần còn lại.',
  'Teal bars: Pikafish Levels 1 to 7. Amber bar: Pikafish Level 8. Grey bars: jqe and AB-JChess. Whiskers mark rating uncertainty.':
    'Cột xanh: Pikafish cấp 1 đến 7. Cột cam: Pikafish cấp 8. Cột xám: jqe và AB-JChess. Vạch sai số cho biết độ bất định của hệ số.',
  'Measured November 2026 (anchor: random legal moves = 1500).':
    'Đo tháng 11 năm 2026 (mốc: nước đi hợp lệ ngẫu nhiên = 1500).',
  'Pikafish Level 7 (Red) against Pikafish Level 8 (Black), played and evaluated on public positions only. Level 7 builds an early edge before Level 8 takes over in the middlegame and mates on ply 62.':
    'Pikafish cấp 7 (Đỏ) đấu Pikafish cấp 8 (Đen), chơi và đánh giá chỉ trên thế cờ công khai. Cấp 7 dẫn trước sớm, rồi cấp 8 giành thế ở trung cuộc và chiếu hết ở nửa nước thứ 62.',
  'Jieqi study: Pikafish Level 7 vs Pikafish Level 8':
    'Ván mẫu cờ úp: Pikafish cấp 7 đấu Pikafish cấp 8',
  'Teal line: Pikafish Level 7. Amber line: Pikafish Level 8. Dice marks show flip luck.':
    'Đường xanh: Pikafish cấp 7. Đường cam: Pikafish cấp 8. Dấu xúc xắc cho biết may rủi khi lật quân.',
  'Analysis, board editor and game review': 'Phân tích, chỉnh bàn cờ và xem lại ván',
  'The [analysis board](/analysis/xiangqi) runs Pikafish in your browser via WebAssembly, so nothing you analyze leaves your device. Paste a FEN or move list, or set up an endgame point by point in the [board editor](/editor/xiangqi), then switch on the engine. The 11 MB net downloads once.':
    '[Bàn phân tích](/analysis/xiangqi) chạy Pikafish trong trình duyệt qua WebAssembly, nên không có gì bạn phân tích rời khỏi thiết bị. Dán FEN hoặc danh sách nước đi, hoặc bày tàn cuộc từng điểm trong [trình chỉnh bàn cờ](/editor/xiangqi), rồi bật engine. Mạng 11 MB chỉ tải một lần.',
  'Every finished xiangqi game on the site can also be sent for server review: Pikafish flags mistakes, blunders and missed lines across the move list. In jieqi, banqi and flip jungle, review prices every flip so you see choices apart from luck ([Separating skill from luck](/blog/skill-vs-luck)).':
    'Mỗi ván cờ tướng đã kết thúc trên trang cũng có thể gửi lên máy chủ để phân tích: Pikafish đánh dấu nước sai, nước hỏng và đường bị bỏ lỡ trên cả danh sách nước. Với cờ úp, cờ lật và cờ thú lật, phần phân tích định giá từng lần lật quân để bạn thấy phần mình chọn tách khỏi phần may rủi ([Tách kỹ năng khỏi may rủi](/blog/skill-vs-luck)).',
  'To run Pikafish on your own computer, download a release from the [official Pikafish project](https://github.com/official-pikafish/Pikafish), which hosts the source code and build instructions. Its home page is [pikafish.com](https://pikafish.com/).':
    'Muốn chạy Pikafish trên máy của bạn, hãy tải bản phát hành từ [dự án Pikafish chính thức](https://github.com/official-pikafish/Pikafish), nơi có mã nguồn và hướng dẫn build. Trang chủ của dự án là [pikafish.com](https://pikafish.com/).',
  'Pikafish is free software under GPL-3.0. Mistboard runs it with the CC0 xiangqi net from [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE). The [source page](/source) lists every engine on the site with its licence and source code.':
    'Pikafish là phần mềm tự do theo giấy phép GPL-3.0. Mistboard chạy Pikafish với mạng cờ tướng CC0 của [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE). [Trang mã nguồn](/source) liệt kê mọi engine trên trang, kèm giấy phép và mã nguồn.',
  'Yes. Select Play Pikafish to pick your side and clock and start a game in your browser. The same setup panel offers eight easier Fairy-Stockfish levels.':
    'Có. Chọn Chơi với Pikafish để chọn bên, chọn đồng hồ và bắt đầu ván ngay trên trình duyệt. Cùng bảng thiết lập đó có tám cấp Fairy-Stockfish dễ hơn.',
  'Yes. Open the analysis board, enter a position or import a game, and switch on the engine. Pikafish runs locally in your browser after loading an 11 MB net once.':
    'Có. Mở bàn phân tích, nhập thế cờ hoặc nhập ván đấu rồi bật engine. Pikafish chạy ngay trong trình duyệt sau khi tải mạng 11 MB một lần.',
  'Can I use Pikafish on iPhone, iPad or Android without an app?':
    'Có thể dùng Pikafish trên iPhone, iPad hoặc Android mà không cần ứng dụng không?',
  'Yes. Mistboard works in mobile browsers on iOS and Android with nothing to install. Bot games run on Mistboard servers so play stays fast on any phone.':
    'Có. Mistboard chạy trên trình duyệt di động iOS và Android, không cần cài gì. Ván với máy chạy trên máy chủ của Mistboard nên vẫn nhanh trên mọi điện thoại.',
  'How do I set up a custom endgame and analyze it with Pikafish?':
    'Làm sao bày một tàn cuộc tùy ý và phân tích bằng Pikafish?',
  'Open the xiangqi board editor, place each general, advisor, elephant, horse, chariot, cannon and soldier on the points you want, pick the side to move, and send the position straight to the analysis board.':
    'Mở trình chỉnh bàn cờ tướng, đặt tướng, sĩ, tượng, mã, xe, pháo và tốt vào các điểm bạn muốn, chọn bên đi trước, rồi gửi thế cờ thẳng sang bàn phân tích.',
  'Yes. Playing, the bot ladders, jieqi, game review, the board editor and the analysis board are all free, with no account required.':
    'Có. Chơi cờ, các cấp máy, cờ úp, xem lại ván, trình chỉnh bàn cờ và bàn phân tích đều miễn phí, không cần tài khoản.',
  'How strong is Pikafish compared to Fairy-Stockfish?':
    'Pikafish mạnh hơn Fairy-Stockfish bao nhiêu?',
  'On Mistboard, Pikafish searches three million positions a move and sits at 2334, ahead of Fairy-Stockfish Level 8 at 2304 (one million nodes). Levels 1 to 8 span from 1637 to 2304.':
    'Trên Mistboard, Pikafish tính ba triệu thế cờ mỗi nước và đạt 2334, trên Fairy-Stockfish cấp 8 ở 2304 (một triệu nút). Các cấp 1 đến 8 trải từ 1637 đến 2304.',
  "Download releases and source from the official Pikafish project on GitHub. That package includes Pikafish's own net, which is stronger than the free CC0 net Mistboard runs.":
    'Tải bản phát hành và mã nguồn từ dự án Pikafish chính thức trên GitHub. Gói đó kèm mạng riêng của Pikafish, mạnh hơn mạng CC0 miễn phí mà Mistboard dùng.',
  'No. PikaJieQi receives only the public face-down board you see, enforced by build tests that fail if a hidden piece identity enters its payload.':
    'Không. PikaJieQi chỉ nhận bàn cờ úp công khai như bạn thấy, và các bài kiểm tra khi build sẽ thất bại nếu danh tính một quân úp lọt vào dữ liệu gửi cho nó.',
  'How does Pikafish at jieqi compare to AB-JChess and jqe?':
    'Pikafish chơi cờ úp so với AB-JChess và jqe thế nào?',
  'On our November 2026 jieqi ladder (random legal moves = 1500), Pikafish runs from Level 1 at 1760 to Level 8 at 2454, below jqe at 2468 and AB-JChess at 2592.':
    'Trên thang cờ úp tháng 11 năm 2026 của chúng tôi (nước đi hợp lệ ngẫu nhiên = 1500), Pikafish đi từ cấp 1 ở 1760 đến cấp 8 ở 2454, dưới jqe ở 2468 và AB-JChess ở 2592.',
  'Measured Fairy-Stockfish Level 2 again: its rating is now 1732, up from 1713.':
    'Đã đo lại Fairy-Stockfish cấp 2: điểm xếp hạng nay là 1732, trước đây là 1713.',

  // Ladder chart labels (inside its SVG). Engine names stay; "Level" is "cấp".
  'Anchor: random legal = 1500': 'Mốc: nước hợp lệ ngẫu nhiên = 1500',
  'Fairy-Stockfish Level 1': 'Fairy-Stockfish cấp 1',
  'Fairy-Stockfish Level 2': 'Fairy-Stockfish cấp 2',
  'Fairy-Stockfish Level 3': 'Fairy-Stockfish cấp 3',
  'Fairy-Stockfish Level 4': 'Fairy-Stockfish cấp 4',
  'Fairy-Stockfish Level 5': 'Fairy-Stockfish cấp 5',
  'Fairy-Stockfish Level 6': 'Fairy-Stockfish cấp 6',
  'Fairy-Stockfish Level 7': 'Fairy-Stockfish cấp 7',
  'Fairy-Stockfish Level 8': 'Fairy-Stockfish cấp 8',
  Pikafish: 'Pikafish',
  'Pikafish Level 1': 'Pikafish cấp 1',
  'Pikafish Level 2': 'Pikafish cấp 2',
  'Pikafish Level 3': 'Pikafish cấp 3',
  'Pikafish Level 4': 'Pikafish cấp 4',
  'Pikafish Level 5': 'Pikafish cấp 5',
  'Pikafish Level 6': 'Pikafish cấp 6',
  'Pikafish Level 7': 'Pikafish cấp 7',
  'Pikafish Level 8': 'Pikafish cấp 8',
  jqe: 'jqe',
  'AB-JChess': 'AB-JChess',

  // Index card words (inside its SVG). PIKAFISH is a name and stays.
  XIANGQI: 'CỜ TƯỚNG',
  PIKAFISH: 'PIKAFISH',
  'PLAY IT IN YOUR BROWSER': 'CHƠI NGAY TRÊN TRÌNH DUYỆT',
};

export const choiCoTuongVoiMayArticle = deriveTranslation(pikafishArticle, {
  slug: 'choi-co-tuong-voi-may',
  sourceLang: 'vi',
  dict: CHOI_CO_TUONG_VOI_MAY_VI,
});
