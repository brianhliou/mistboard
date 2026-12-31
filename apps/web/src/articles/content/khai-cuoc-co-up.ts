// Vietnamese translation of the jieqi openings article, at its own slug.
//
// NOT a second article. jieqi-openings is the single structural source; this file
// is only the dictionary that turns its strings Vietnamese. Add a section to the
// English page and it appears here automatically, in English, until a line is
// added below. See derived-translation.ts for why the hand-authored model was
// dropped.
//
// The slug is the phrase a Vietnamese player searches, `khai cuoc co up`, rather
// than a /vi/ prefix: the prefix belongs to interface locales and the language
// policy closes that set at en/zh-Hans/zh-Hant.
//
// The rules link inside the prose points at the Vietnamese rules page, luat-co-up,
// so that page has to be published before this one is.
//
// No status override, deliberately. co-up carries one because it was held for a
// native read; that hold was retired on 2026-08-29 when machine translation
// became the shipping standard. This page inherits jieqi-openings' status and
// date, so it publishes when the English page does, and articles-meta-sync
// fails the build until the server's unpublished set agrees.
//
// The diagram labels below are swapped inside the rendered SVG by
// deriveTranslation, since the renderer calls the thunk with no arguments and
// the label parameters those builders accept are unreachable from here.

import { deriveTranslation } from '../derived-translation.js';
import { jieqiOpeningsArticle } from './jieqi-openings.js';

export const KHAI_CUOC_CO_UP_VI: Record<string, string> = {
  'Jieqi Openings, Tested on 69,594 Engine Games':
    'Khai cuộc cờ úp, kiểm chứng qua 69.594 ván engine',
  'Seven jieqi first moves, played out by two strong engines over 69,594 games and set beside the ranking experienced Chinese players give.':
    'Bảy nước đi đầu tiên trong cờ úp, được hai engine mạnh chơi qua 69.594 ván và đặt cạnh bảng xếp hạng của những người chơi Trung Quốc giàu kinh nghiệm.',
  'The edge soldier move scored best for Red, 55.2%. The soldier push that strong players recommend came second with 53.5%.':
    'Tốt biên cho Đỏ tỷ lệ điểm cao nhất, 55,2%. Nước tiến tốt mà người chơi mạnh khuyên dùng đứng thứ hai với 53,5%.',
  'Capturing with a cannon on move one scored worst, 47.3%.':
    'Dùng pháo ăn quân ngay nước đầu có tỷ lệ điểm thấp nhất, 47,3%.',
  'The piece that turns up matters more than the move. After the edge soldier move Red scored 64.4% with a chariot and 47.4% with an advisor.':
    'Lật ra quân gì quan trọng hơn đi nước nào. Sau nước tốt biên, Đỏ đạt 64,4% khi lật ra xe và 47,4% khi lật ra sĩ.',
  'Two engines played these games against themselves, so the scores may not carry over to games between people.':
    'Hai engine tự đấu với chính mình trong các ván này, nên các tỷ lệ này có thể không đúng với ván giữa người với người.',
  'Jieqi has no opening book. Chinese players have argued for years over a ranking of five first moves. We found no published games that test it.':
    'Cờ úp không có sách khai cuộc. Người chơi Trung Quốc đã tranh luận nhiều năm về thứ hạng của năm nước đi đầu tiên. Chúng tôi không tìm thấy ván cờ nào được công bố để kiểm chứng thứ hạng đó.',
  'We had two strong jieqi engines, [AB-JChess and jqe](/blog/ab-jchess-vs-jqe), play out seven first moves on about 5,000 shuffles each, 69,594 games in all. The players’ favorite held up, and so did their warning about the cannons. But a move they put near the bottom came out on top.':
    'Chúng tôi cho hai engine cờ úp mạnh, [AB-JChess và jqe](/blog/ab-jchess-vs-jqe), chơi bảy nước đi đầu tiên, mỗi nước trên khoảng 5.000 cách xáo quân, tổng cộng 69.594 ván. Nước được người chơi ưa chuộng nhất vẫn đứng vững, và lời cảnh báo của họ về pháo cũng vậy. Nhưng một nước họ xếp gần cuối lại đứng đầu.',
  'A first move is also a lottery ticket': 'Nước đi đầu tiên cũng là một tấm vé số',
  'A face-down piece moves as the piece that belongs on its point. On a cannon point it moves and captures like a cannon, once. Then it turns over and plays as itself. The [rules page](/rules/jieqi) has the rest.':
    'Quân úp đi như quân vốn thuộc về vị trí nó đang đứng. Ở vị trí pháo, nó đi và ăn như pháo, đúng một lần. Rồi nó lật lên và chơi bằng chính thân phận của mình. [Trang luật](/blog/luat-co-up) nói phần còn lại.',
  'So the first move spends one of those single uses and draws a piece at random. Strong players rank openings by both: how much the point was worth while the piece was hidden, and how bad the worst draw is.':
    'Vậy nên nước đầu tiên tiêu mất một trong những lần dùng duy nhất đó và rút ngẫu nhiên một quân. Người chơi mạnh xếp hạng khai cuộc theo cả hai: vị trí ấy đáng giá bao nhiêu khi quân còn úp, và lần rút xấu nhất tệ đến đâu.',
  'The edge soldier comes first': 'Tốt biên đứng đầu',
  'The seven first moves, from Red’s side. The long arrow is the cannon capture.':
    'Bảy nước đi đầu tiên, nhìn từ phía Đỏ. Mũi tên dài là nước pháo ăn quân.',
  'First move': 'Nước đầu tiên',
  'What players say': 'Người chơi nói gì',
  'Edge soldier, a4-a5': 'Tốt biên, a4-a5',
  'Soldier push, c4-c5': 'Tiến tốt, c4-c5',
  'Elephant, c1-e3': 'Tượng, c1-e3',
  'Not on the list': 'Không có trong danh sách',
  'Central soldier, e4-e5': 'Tốt giữa, e4-e5',
  'Horse, h1-g3': 'Mã, h1-g3',
  'Crossed cannon, h3-h7': 'Pháo qua sông, h3-h7',
  'Good on a soldier, bad on a horse.': 'Hay khi lật ra tốt, dở khi lật ra mã.',
  'Cannon capture, b3-b10': 'Pháo ăn quân, b3-b10',
  'Losing, when both cannons do it.': 'Thua, nếu cả hai pháo cùng làm vậy.',
  'The last two columns are Red’s score with each engine playing both sides, counting a draw as half. Each is good to about 1.3 points either way. The verdicts come from a player with more than four hundred games, writing in the largest jieqi thread on Zhihu.':
    'Hai cột cuối là tỷ lệ điểm của Đỏ khi mỗi engine tự chơi cả hai bên, ván hòa tính nửa điểm. Mỗi con số có sai số khoảng 1,3 điểm phần trăm về mỗi phía. Các đánh giá là của một người đã chơi hơn bốn trăm ván, viết trong chủ đề cờ úp lớn nhất trên Zhihu.',
  'Players mark the edge soldier down because a horse that turns up there is stuck on the side of the board. When a horse did turn up there, Red still scored 52.2%.':
    'Người chơi đánh giá thấp tốt biên vì con mã lật ra ở đó sẽ bị kẹt bên rìa bàn cờ. Nhưng khi thật sự lật ra mã, Đỏ vẫn đạt 52,2%.',
  'Its lead over the soldier push is small: 1.6 points, give or take 1.3. We replayed the top two on 3,900 of the same shuffles with four times the thinking, and the edge soldier still led by 2.0 points, give or take 1.5. With AB-JChess alone the two are too close to separate. Either move is a sound choice, and both beat the crossed cannon with both engines.':
    'Khoảng cách của nó so với tiến tốt là nhỏ: 1,6 điểm phần trăm, sai số 1,3. Chúng tôi cho chơi lại hai nước đứng đầu trên 3.900 cách xáo quân giống như trước với lượng tính toán gấp bốn lần, và tốt biên vẫn dẫn 2,0 điểm phần trăm, sai số 1,5. Chỉ tính riêng AB-JChess thì hai nước quá sát nhau, không phân định được. Chọn nước nào cũng ổn, và cả hai đều hơn pháo qua sông với cả hai engine.',
  'Soldier push or crossed cannon': 'Tiến tốt hay pháo qua sông',
  'One highly rated player went further and compared the top two on the list for every piece that could turn up. Their verdict was the soldier push every time except on an advisor.':
    'Một người chơi có điểm số cao còn đi xa hơn và so sánh hai nước đứng đầu danh sách theo từng quân có thể lật ra. Kết luận của họ: luôn là tiến tốt, trừ khi lật ra sĩ.',
  'What turns up': 'Lật ra quân gì',
  'Soldier push': 'Tiến tốt',
  'That is a good call for something worked out by hand. The push is clearly better with a chariot, a cannon or a horse, and the advisor really is the exception. The engines disagree on one point: with a soldier, the likeliest draw, the two moves come out level. The elephant leans toward the push, within the margin of error.':
    'Với một kết luận tính bằng tay thì như vậy là rất chuẩn. Tiến tốt rõ ràng tốt hơn khi lật ra xe, pháo hoặc mã, và sĩ đúng là ngoại lệ. Các engine chỉ không đồng ý ở một điểm: khi lật ra tốt, khả năng dễ gặp nhất, hai nước ngang nhau. Lật ra tượng thì hơi nghiêng về tiến tốt, nhưng nằm trong sai số.',
  'Why the cannon capture fails': 'Vì sao pháo ăn quân thất bại',
  'A cannon point can jump the black cannon on move one and take the piece on the horse point behind it. The piece that lands on b10 now stands next to Black’s chariot point. If it turns up as a chariot, Black takes it at once. That happened in every one of those games, and Red scored 25.1%.':
    'Quân ở vị trí pháo có thể nhảy qua pháo Đen ngay nước đầu và ăn quân ở vị trí mã phía sau. Quân vừa đáp xuống b10 lúc này đứng sát vị trí xe của Đen. Nếu nó lật ra là xe, Đen ăn ngay. Điều đó xảy ra trong mọi ván như vậy, và Đỏ chỉ đạt 25,1%.',
  'If a soldier turns up, Red has little to lose and scored 55.3%. With any other piece Red came out level or a little behind. We tested one capture, while the players’ warning is about doing it with both cannons.':
    'Nếu lật ra tốt, Đỏ chẳng có gì nhiều để mất và đạt 55,3%. Với các quân khác, Đỏ ngang bằng hoặc kém một chút. Chúng tôi chỉ thử một lần ăn quân, còn lời cảnh báo của người chơi là về việc dùng cả hai pháo.',
  'The draw matters more than the move': 'Lật ra quân gì quan trọng hơn đi nước nào',
  'The best and worst openings are 7.9 points apart. The best and worst draws after the edge soldier move are 17.0 apart.':
    'Khai cuộc tốt nhất và tệ nhất cách nhau 7,9 điểm phần trăm. Sau nước tốt biên, lần lật tốt nhất và tệ nhất cách nhau 17,0.',
  'Red turns up': 'Đỏ lật ra',
  'Red’s score': 'Tỷ lệ điểm của Đỏ',
  'AB-JChess replies': 'AB-JChess đáp',
  'jqe replies': 'jqe đáp',
  'Black’s reply depends on what Red turned up. Against a soldier or an advisor both engines push the far edge soldier, and against a cannon both play b10-a8, which blocks its line to the chariot point. They part ways only on the chariot.':
    'Nước đáp của Đen tùy vào quân Đỏ lật ra. Gặp tốt hoặc sĩ, cả hai engine đều tiến tốt biên ở cánh bên kia, còn gặp pháo thì cả hai đi b10-a8, chặn đường pháo tới vị trí xe. Chúng chỉ khác nhau khi gặp xe.',
  'Black’s own first draw can cancel Red’s start. When Black turned up a chariot, Red’s score after the edge soldier move fell to 48.3%. When it was an advisor, Red scored 62.4%.':
    'Lần lật đầu tiên của Đen có thể xóa lợi thế ban đầu của Đỏ. Khi Đen lật ra xe, tỷ lệ điểm của Đỏ sau nước tốt biên giảm còn 48,3%. Khi Đen lật ra sĩ, Đỏ đạt 62,4%.',
  'Players also have advice for Black when the soldier push turns up a chariot: develop a horse and race for a chariot of your own. Both engines pushed the central soldier instead, e7-e6, every time. Neither found a cure. Red scored 68.2%.':
    'Người chơi cũng có lời khuyên cho Đen khi nước tiến tốt lật ra xe: ra mã và chạy đua để có xe của mình. Cả hai engine thì lần nào cũng tiến tốt giữa, e7-e6. Không bên nào tìm ra cách giải. Đỏ đạt 68,2%.',
  'Advice we did not test': 'Những lời khuyên chúng tôi chưa kiểm chứng',
  'Two more beliefs from the same players are worth knowing, with no games behind them here. A chariot is worth about two cannons, because no fixed guard stands in front of a jieqi general. And once three of your chariots, horses or cannons are out and active, stop turning pieces over and attack, since a quiet flip hands your opponent a free move.':
    'Còn hai quan niệm nữa của những người chơi ấy đáng biết, dù ở đây không có ván nào chứng minh. Một xe đáng giá khoảng hai pháo, vì trước mặt tướng trong cờ úp không có quân canh cố định. Và khi đã có ba quân trong số xe, mã, pháo lộ mặt và hoạt động, hãy ngừng lật và tấn công, vì một nước lật yên ả là tặng không đối thủ một nước đi.',
  'How far to trust this': 'Tin được đến đâu',
  'Each engine played both sides at 200,000 positions a move, and every opening was played on the same shuffles. An engine at that setting gives the same reply to the same position every time, so a quiet opening met one defense for each piece that turned up. A better defense could change the order, most easily at the top, where the gaps are small.':
    'Mỗi engine tự chơi cả hai bên với 200.000 thế cờ mỗi nước, và mọi khai cuộc đều dùng cùng những cách xáo quân. Ở thiết lập đó, engine luôn đáp giống nhau trước cùng một thế cờ, nên một khai cuộc yên ả chỉ gặp đúng một cách phòng thủ cho mỗi quân lật ra. Một cách phòng thủ hay hơn có thể thay đổi thứ hạng, dễ nhất là ở nhóm đầu, nơi khoảng cách rất nhỏ.',
  'Engines also never tire or run short of time, and people do. A move that needs careful play for a long time may do worse on a five-minute clock.':
    'Engine cũng không bao giờ mệt hay thiếu thời gian, còn con người thì có. Một nước đòi hỏi chơi cẩn thận suốt thời gian dài có thể kém hơn khi đồng hồ chỉ có năm phút.',
  'The players’ ranking, the piece-by-piece comparison and the advice for Black come from [What do you make of Tiantian Xiangqi’s jieqi mode?](https://www.zhihu.com/question/53501615), the largest jieqi discussion we have found. The piece values come from [Notes on Jieqi, Part 1](https://zhuanlan.zhihu.com/p/347466882). Both are in Chinese.':
    'Thứ hạng của người chơi, phần so sánh theo từng quân và lời khuyên cho Đen lấy từ [Bạn nghĩ sao về chế độ cờ úp của Tiantian Xiangqi?](https://www.zhihu.com/question/53501615), cuộc thảo luận về cờ úp lớn nhất chúng tôi tìm được. Giá trị quân lấy từ [Ghi chép về cờ úp, phần 1](https://zhuanlan.zhihu.com/p/347466882). Cả hai đều bằng tiếng Trung.',
  'The engines are [AB-JChess](https://github.com/lxsgx23/AB-JChess) by Huorongrong and Laoxu (Kouza), in its October 31, 2026 release, and [jqe](https://github.com/devinokeefe/jieqi). Both are open source.':
    'Hai engine là [AB-JChess](https://github.com/lxsgx23/AB-JChess) của Huorongrong và Laoxu (Kouza), bản phát hành ngày 31 tháng 10 năm 2026, và [jqe](https://github.com/devinokeefe/jieqi). Cả hai đều là mã nguồn mở.',
  'Jieqi Openings: The Best First Move, Tested':
    'Khai cuộc cờ úp: nước đi đầu tiên tốt nhất, đã kiểm chứng',
  'Jieqi and xiangqi players who want to know what the first move is worth, and English speakers who cannot read the Chinese discussions.':
    'Người chơi cờ úp và cờ tướng muốn biết nước đi đầu tiên đáng giá bao nhiêu, và những ai không đọc được các cuộc thảo luận tiếng Trung.',
  'AB-JChess vs jqe': 'AB-JChess gặp jqe',
  'SEVEN FIRST MOVES': 'BẢY NƯỚC ĐI ĐẦU TIÊN',
  'i7-i6': 'i7-i6',
  'b10-c8': 'b10-c8',
  'b10-a8': 'b10-a8',
  'a7-a6': 'a7-a6',
  'c7-c6': 'c7-c6',
  'Added a second run of the top two first moves, with four times the thinking. The edge soldier still leads.':
    'Bổ sung lượt thử thứ hai cho hai nước đi đầu tốt nhất, với lượng tính toán gấp bốn lần. Tốt biên vẫn dẫn đầu.',
  'Jieqi Openings, Tested': 'Khai cuộc cờ úp, đã kiểm chứng',
  'Soldier': 'Tốt',
  'Every piece but the two generals starts face-down and shuffled. Neither player knows their own.':
    'Mọi quân trừ hai tướng đều bắt đầu úp và đã xáo. Không bên nào biết quân của chính mình.',
  'Standard. No bad reveal.': 'Chuẩn mực. Không có kết quả lật nào xấu.',
  'Risky. Exposed in the middle.': 'Mạo hiểm. Hở ở giữa bàn.',
  'Poor. An edge horse is stuck.': 'Kém. Mã ở biên bị kẹt.',
  'Odds': 'Xác suất',
  'Chariot': 'Xe',
  'Cannon': 'Pháo',
  'Horse': 'Mã',
  'Elephant': 'Tượng',
  'Advisor': 'Sĩ',
  'Crossed cannon': 'Pháo qua sông',
  'Play Jieqi': 'Chơi cờ úp',
  'Sources': 'Nguồn',
  'SHUFFLED START': 'THẾ BAN ĐẦU ĐÃ XÁO',
};

export const khaiCuocCoUpArticle = deriveTranslation(jieqiOpeningsArticle, {
  slug: 'khai-cuoc-co-up',
  sourceLang: 'vi',
  dict: KHAI_CUOC_CO_UP_VI,
});
