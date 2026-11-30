// Vietnamese translation of the meng-fanrui player page, at its own slug.
//
// NOT a second article. meng-fanrui is the single structural source; this file
// is only the dictionary that turns its strings Vietnamese. See
// derived-translation.ts for the mechanism.
//
// The slug is the phrase Vietnamese players search, `mạnh phồn duệ`, with
// `cờ tướng` after it, rather than a /vi/ prefix: the prefix belongs to
// interface locales and the language policy closes that set at
// en/zh-Hans/zh-Hant. Chinese players and places carry their Hán-Việt names.
//
// Machine-drafted 2026-11-30, not native-reviewed. Machine translation is the
// shipping standard (set 2026-08-29). Part of the four-week Vietnamese search
// test set 2026-11-30, dated into its own article slot.
//
// Beyond the strings articleStrings collects, the dictionary also covers the
// tldr, the image alts and credit, the word cells of the record table and the
// players' names on the replay boards. The engine notes on the boards stay
// English, as on the zh pages and the lai-ly-huynh-co-tuong page, and so do
// the round and time-control fields, which are kept as DPXQ records them.

import { deriveTranslation } from '../derived-translation.js';
import { mengFanruiArticle } from './meng-fanrui.js';

export const MANH_PHON_DUE_CO_TUONG_VI: Record<string, string> = {
  // Front matter
  'Meng Fanrui 孟繁睿': 'Mạnh Phồn Duệ',
  'Meng Fanrui 孟繁睿: 2025 year-end champion, games and analysis':
    'Mạnh Phồn Duệ: nhà vô địch cờ tướng Trung Quốc 2025, các ván đấu và phân tích',
  "The 2025 Chinese Xiangqi Association year-end champion and men's points leader. Three of his 2026 wins in full, including a 5+3 tiebreak, with the engine's candidate lines branching at each turning point.":
    'Nhà vô địch chung kết cuối năm 2025 của Hiệp hội Cờ tướng Trung Quốc và kỳ thủ nam dẫn đầu bảng điểm thi đấu. Ba ván thắng năm 2026 của anh được xem trọn vẹn, có cả một ván cờ nhanh phân định 5+3, với các biến ứng viên của engine rẽ nhánh ở mỗi bước ngoặt.',
  'Xiangqi players looking up Meng Fanrui, his year-end title and his games. English source for the usual reviewed English and Chinese editions.':
    'Người chơi cờ tướng muốn tìm hiểu về Mạnh Phồn Duệ, chức vô địch cuối năm và các ván đấu của anh.',
  'Meng Fanrui in glasses and a black jacket at the board.': 'Mạnh Phồn Duệ đeo kính, mặc áo khoác đen, ngồi bên bàn cờ.',
  "Meng Fanrui won the men's 2025 Chinese Xiangqi Association year-end finals and finished the year first on its competition-points list.":
    'Mạnh Phồn Duệ vô địch nội dung nam vòng chung kết cuối năm 2025 của Hiệp hội Cờ tướng Trung Quốc và kết thúc năm ở vị trí số một trên bảng điểm thi đấu của hiệp hội.',
  'In the 39 games held here from four 2026 events, he won seven, drew 30 and lost two.':
    'Trong 39 ván từ bốn giải đấu năm 2026 được lưu ở đây, anh thắng bảy, hòa 30 và thua hai.',
  "Three full wins with both colours. At each marked move the engine's best candidates branch off the game, with the opponent's close replies nested under them.":
    'Ba ván thắng trọn vẹn, cầm cả quân Đỏ lẫn quân Đen. Ở mỗi nước được đánh dấu, các nước ứng viên tốt nhất của engine rẽ nhánh khỏi ván cờ, kèm các nước đáp sát nút của đối thủ lồng bên dưới.',

  // Intro
  'Meng Fanrui in a black jacket at the board, studying the position.':
    'Mạnh Phồn Duệ mặc áo khoác đen bên bàn cờ, đang nghiên cứu thế cờ.',
  'Meng Fanrui at the 2025 year-end finals in Chengmai, December 2025.':
    'Mạnh Phồn Duệ tại vòng chung kết cuối năm 2025 ở Trừng Mại, tháng 12 năm 2025.',
  'Chinese Xiangqi Association': 'Hiệp hội Cờ tướng Trung Quốc',
  "Meng Fanrui is the Chinese Xiangqi Association's 2025 men's champion. He won the year-end final against He Wenzhe in a fast tiebreak game, and finished the year first on the association's points list.":
    'Mạnh Phồn Duệ là nhà vô địch nam năm 2025 của Hiệp hội Cờ tướng Trung Quốc. Anh thắng Hà Văn Triết ở trận chung kết cuối năm trong một ván cờ nhanh phân định, và kết thúc năm ở vị trí số một trên bảng điểm của hiệp hội.',
  'Below are three of his 2026 wins, two with black and one with red. Where a game turned, the move list branches into the engine\'s best alternatives. The branches are Pikafish lines, not moves from the game.':
    'Dưới đây là ba ván thắng năm 2026 của anh, hai ván cầm quân Đen và một ván cầm quân Đỏ. Ở chỗ ván cờ đổi chiều, danh sách nước đi rẽ nhánh sang các phương án tốt nhất của engine. Các nhánh này là biến của Pikafish, không phải nước đi trong ván.',

  // The year-end champion
  'The year-end champion': 'Nhà vô địch cuối năm',
  "The finals brought together the leading players from the year's competition-points standings and two world-championship wildcards. Meng came through his group, beat Yin Sheng in the semifinal tiebreak and met He in the final. Tang Dan won the women's title at the same event.":
    'Vòng chung kết quy tụ những kỳ thủ dẫn đầu bảng điểm thi đấu của năm cùng hai suất đặc cách từ giải vô địch thế giới. Mạnh Phồn Duệ vượt qua vòng bảng, thắng Doãn Thăng ở loạt cờ nhanh phân định bán kết và gặp Hà Văn Triết ở chung kết. Đường Đan giành chức vô địch nữ tại cùng giải đấu.',
  "The points accumulate across the association's competition calendar. The [governing body's report](https://www.sport.gov.cn/qpzx/n27319120/c29332503/content.html) records both the title and the points lead.":
    'Điểm được cộng dồn qua lịch thi đấu của hiệp hội. [Báo cáo của cơ quan quản lý](https://www.sport.gov.cn/qpzx/n27319120/c29332503/content.html) ghi nhận cả chức vô địch lẫn vị trí dẫn đầu bảng điểm.',

  // National Team Championship
  'National Team Championship, Zhangjiakou': 'Giải vô địch đồng đội quốc gia, Trương Gia Khẩu',
  "Hebei won the men's national team championship on 2 April 2026. Meng played alongside Yang Shizhe, Lu Weitao and Zhang Bojia. His nine games in our archive contain two wins and seven draws.":
    'Hà Bắc vô địch giải đồng đội nam quốc gia ngày 2 tháng 4 năm 2026. Mạnh Phồn Duệ thi đấu cùng Dương Thế Triết, Lục Vĩ Thao và Trương Bác Giai. Chín ván của anh trong kho lưu trữ của chúng tôi gồm hai ván thắng và bảy ván hòa.',
  "Hebei and Guangdong both finished with 15 match points; Hebei took the title on opponents' points ([event report](https://www.sport.gov.cn/n20001280/n20067662/n20067613/c29516037/content.html)).":
    'Hà Bắc và Quảng Đông cùng kết thúc với 15 điểm trận; Hà Bắc giành chức vô địch nhờ chỉ số điểm đối thủ ([báo cáo giải đấu](https://www.sport.gov.cn/n20001280/n20067662/n20067613/c29516037/content.html)).',

  // Shanghai Cup
  'Shanghai Cup': 'Thượng Hải Bôi',
  "On 9 September, Meng beat Luo Hangyuan twice in the first round of the Shanghai Cup, once with each colour. The replay is the win with black. At Red's 27th move the branches set Luo's choice beside the engine's candidates; follow Meng's reply from there.":
    'Ngày 9 tháng 9, Mạnh Phồn Duệ thắng La Hàng Viễn hai lần ở vòng một Thượng Hải Bôi, mỗi màu quân một lần. Ván được xem lại là ván thắng cầm quân Đen. Ở nước thứ 27 của Đỏ, các nhánh đặt lựa chọn của La Hàng Viễn bên cạnh các nước ứng viên của engine; hãy theo nước đáp của Mạnh Phồn Duệ từ đó.',
  '2026 Shanghai Cup': 'Thượng Hải Bôi 2026',
  "Luo Hangyuan vs Meng Fanrui, 2026 Shanghai Cup, 9 September 2026. Meng won with black in 64 moves. The board opens after red's move 27, with Meng to move.":
    'La Hàng Viễn gặp Mạnh Phồn Duệ, Thượng Hải Bôi 2026, ngày 9 tháng 9 năm 2026. Mạnh Phồn Duệ cầm quân Đen thắng sau 64 nước. Bàn cờ mở ra sau nước thứ 27 của Đỏ, đến lượt Mạnh Phồn Duệ đi.',
  'Meng reached the quarterfinal, where Yin Sheng beat him after a seven-game match and went on to win the event.':
    'Mạnh Phồn Duệ vào tới tứ kết, nơi Doãn Thăng thắng anh sau một trận đấu bảy ván rồi đi tiếp tới chức vô địch.',

  // Division A League
  'Division A League, Hangzhou': 'Giải Giáp A, Hàng Châu',
  "The league records here run from 14 to 18 September. Meng's three wins came against Li Hanlin, Ju Longfei and Yang Siyuan. The games against Ju and Yang were slow games; the win over Li was a 5+3 tiebreak.":
    'Các biên bản giải Giáp A ở đây kéo dài từ ngày 14 đến 18 tháng 9. Ba ván thắng của Mạnh Phồn Duệ là trước Lý Hàn Lâm, Cự Long Phi và Dương Tư Viễn. Các ván gặp Cự Long Phi và Dương Tư Viễn là cờ chậm; ván thắng Lý Hàn Lâm là ván cờ nhanh phân định 5+3.',
  "Start with the slow game against Ju. The board opens after Ju's 27th move, where Pikafish rates Meng's black clearly better but not yet winning. Play on from there as Meng against the bot, or follow the evaluation through the rest of the game.":
    'Hãy bắt đầu với ván cờ chậm gặp Cự Long Phi. Bàn cờ mở ra sau nước thứ 27 của Cự Long Phi, khi Pikafish đánh giá quân Đen của Mạnh Phồn Duệ rõ ràng tốt hơn nhưng chưa thắng. Từ đó hãy chơi tiếp trong vai Mạnh Phồn Duệ với máy, hoặc theo dõi đánh giá suốt phần còn lại của ván.',
  '2026 National Xiangqi Men’s Division A League': 'Giải Giáp A cờ tướng nam toàn quốc 2026',
  "Play Meng's side from move 27": 'Chơi bên Mạnh Phồn Duệ từ nước 27',
  'Ju Longfei vs Meng Fanrui, 2026 National Xiangqi Men’s Division A League, 17 September 2026. Meng won with black in 63 moves.':
    'Cự Long Phi gặp Mạnh Phồn Duệ, giải Giáp A cờ tướng nam toàn quốc 2026, ngày 17 tháng 9 năm 2026. Mạnh Phồn Duệ cầm quân Đen thắng sau 63 nước.',
  "Then look at the 5+3 game against Li. Click a sharp change on its graph, open the branches at the nearby marked move, and replay Meng's reply from there.":
    'Sau đó hãy xem ván 5+3 gặp Lý Hàn Lâm. Bấm vào một chỗ biến động mạnh trên biểu đồ, mở các nhánh ở nước được đánh dấu gần đó, và xem lại nước đáp của Mạnh Phồn Duệ từ đó.',
  'Meng Fanrui vs Li Hanlin, 2026 National Xiangqi Men’s Division A League, 15 September 2026. Meng won with red in 60 moves. The board opens at the start.':
    'Mạnh Phồn Duệ gặp Lý Hàn Lâm, giải Giáp A cờ tướng nam toàn quốc 2026, ngày 15 tháng 9 năm 2026. Mạnh Phồn Duệ cầm quân Đỏ thắng sau 60 nước. Bàn cờ mở ra từ đầu ván.',

  // His games in this set
  'His games in this set': 'Các ván của anh trong bộ sưu tập này',
  'These 39 games cover part of his 2026 season, from 25 February to 18 September. The table counts games with moves from the four events below. It includes the draws and losses alongside the three wins replayed above.':
    'Ba mươi chín ván này thuộc một phần mùa giải 2026 của anh, từ ngày 25 tháng 2 đến 18 tháng 9. Bảng dưới đây đếm các ván có nước đi từ bốn giải đấu bên dưới, gồm cả các ván hòa và ván thua bên cạnh ba ván thắng đã xem lại ở trên.',
  Event: 'Giải đấu',
  Wins: 'Thắng',
  Draws: 'Hòa',
  Losses: 'Thua',
  Games: 'Số ván',
  'Five Rams Cup': 'Ngũ Dương Bôi',
  'National Team Championship': 'Giải vô địch đồng đội quốc gia',
  'Division A League': 'Giải Giáp A',
  Total: 'Tổng cộng',
  "Meng's record in the 39 games held here": 'Thành tích của Mạnh Phồn Duệ trong 39 ván được lưu ở đây',
  'Game records are credited to [DPXQ](https://www.dpxq.com). His full record is on his player page.':
    'Biên bản ván đấu thuộc về [DPXQ](https://www.dpxq.com). Toàn bộ thành tích của anh có trên trang kỳ thủ của anh.',
  "Meng Fanrui's games": 'Các ván của Mạnh Phồn Duệ',
  'The 2026 Division A League': 'Giải Giáp A 2026',

  // Players on the replay boards
  'Meng Fanrui': 'Mạnh Phồn Duệ',
  'Luo Hangyuan': 'La Hàng Viễn',
  'Ju Longfei': 'Cự Long Phi',
  'Li Hanlin': 'Lý Hàn Lâm',

  // Results and the game-record source read the same in Vietnamese.
  '0-1': '0-1',
  '1-0': '1-0',
  DPXQ: 'DPXQ',
};

export const manhPhonDueCoTuongArticle = deriveTranslation(mengFanruiArticle, {
  slug: 'manh-phon-due-co-tuong',
  sourceLang: 'vi',
  dict: MANH_PHON_DUE_CO_TUONG_VI,
  overrides: { publishedAt: '2026-12-04', updatedAt: undefined, updateNote: undefined },
});
