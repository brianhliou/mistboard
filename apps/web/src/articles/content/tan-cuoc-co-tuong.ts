// Vietnamese translation of the xiangqi basic endgames page, at its own slug.
//
// NOT a second article. xiangqi-endgames is the single structural source; this
// file is only the dictionary that turns its strings Vietnamese. See
// derived-translation.ts for the mechanism.
//
// The slug is the phrase Vietnamese players search, `tàn cuộc cờ tướng`,
// rather than a /vi/ prefix: the prefix belongs to interface locales and the
// language policy closes that set at en/zh-Hans/zh-Hant. The source covers
// practical basic endgames (which material wins and which draws), not composed
// problems, so the page is titled for tàn cuộc and does not claim `cờ thế`.
//
// The English page builds its words from ../xiangqi-endgames-text.ts, so this
// dictionary is keyed the same way: page texts by their ENDGAME_PAGE_TEXT key
// (a new key fails the typecheck until it has a line here), the glossary by
// position, and each table row by its corpus id, from which the linked
// material cell, the board label and the key idea are rebuilt exactly as the
// English page writes them.
//
// Machine-drafted 2026-11-30, not native-reviewed. Machine translation is the
// shipping standard (set 2026-08-29). Part of the four-week Vietnamese search
// test set 2026-11-30, dated into its own article slot. The manuals' grade
// words keep their characters, with the Hán-Việt reading in the glossary.

import { deriveTranslation } from '../derived-translation.js';
import {
  ENDGAME_GRADE_GLOSSARY,
  ENDGAME_PAGE_TEXT,
  ENDGAME_TABLE,
  type EndgameTableResult,
  endgameDiagramLabel,
  endgameStudyHref,
  endgameTableIdea,
  endgameTableResult,
} from '../xiangqi-endgames-text.js';
import { xiangqiEndgamesArticle } from './xiangqi-endgames.js';

const PAGE_VI = {
  title: 'Tàn cuộc cờ tướng cơ bản: thế nào thắng, thế nào hòa',
  seoTitle: 'Tàn cuộc cờ tướng: bảng thắng hòa của 35 thế tàn cuộc cơ bản',
  cardTitle: 'Tàn cuộc cờ tướng cơ bản',
  summary:
    'Tàn cuộc cờ tướng cơ bản, thế nào thắng và thế nào hòa: bảng 35 thế tàn cuộc thường gặp, kèm kết quả và ý chính của từng thế, mọi kết quả đều được đối chiếu với cơ sở dữ liệu tàn cuộc chessdb.cn, và mọi thế cờ đều có thể luyện ngay với máy.',
  introDecides:
    'Phần lớn các ván tàn cuộc cờ tướng được quyết định bởi hai phép đếm trước khi đi một nước nào: bên tấn công còn lại những quân gì, và hàng phòng thủ còn đứng vững được bao nhiêu. Sĩ và tượng không bao giờ qua sông, nhưng ở quanh tướng nhà thì giá trị của chúng lớn hơn nhiều so với vẻ ngoài. Một con xe đơn độc, quân mạnh nhất trên bàn cờ, thắng được tướng thiếu một tượng nhưng chỉ hòa trước hàng phòng thủ đầy đủ gồm hai sĩ và hai tượng (士象全, sĩ tượng toàn). Ba tốt cao hoặc hai mã thì phá được chính hàng phòng thủ đó.',
  introPractice:
    'Cả 35 thế cờ trong bảng dưới đây đều có trên trang Luyện tập để chơi với máy, trong bộ bài tập của quân tương ứng. Ở các thế thắng, bạn cầm quân Đỏ và chiếu bí; ở các thế hòa, bạn cầm quân Đen và giữ hòa trong 15 nước.',
  practiceButton: 'Luyện các thế tàn cuộc này',
  tableHeading: 'Tàn cuộc nào thắng, tàn cuộc nào hòa',
  tableIntro:
    'Mỗi kết quả là mức đánh giá mà các sách tàn cuộc Trung Quốc dành cho loại tàn cuộc đó (thang đánh giá ở bên dưới), minh họa bằng một thế cờ thuộc loại ấy. Ở thế **xảo thắng** (巧胜) thì lực lượng như vậy thường là hòa nhưng riêng thế này thắng được; ở thế **khó thắng** (难胜) bàn cờ cho thấy thế trận giữ được hòa. **Sĩ tượng toàn** (士象全) là hai sĩ và hai tượng. Tốt được gọi tên theo quãng đường đã đi: **tốt lụt** (底兵) đứng ở hàng cuối cùng, **tốt thấp** (低兵) cách hàng cuối một hàng, còn **tốt cao** (高兵) đứng xa hơn về phía sau, nơi nó vẫn còn đánh xuống được cung tướng. Mỗi tên thế cờ trong bảng sẽ mở thế cờ đó trong các bộ bài luyện tập.',
  gradesIntro:
    'Các sách tàn cuộc đánh giá một thế cờ theo thang sáu bậc. Bảng dùng bốn bậc: một tàn cuộc 必胜 hoặc 必和 được ghi là 例胜 hoặc 例和, tức là nói nhẹ đi kết quả chứ không bao giờ nói sai kết quả.',
  headerGrade: 'Bậc',
  headerClaim: 'Ý nghĩa',
  headerMaterial: 'Lực lượng',
  headerResult: 'Kết quả',
  headerIdea: 'Ý chính',
  resultWin: 'Thắng (例胜)',
  resultDraw: 'Hòa (例和)',
  resultTrickyWin: 'Xảo thắng (巧胜)',
  resultHardWin: 'Khó thắng (难胜)',
  groupSoldier: 'Tàn cuộc tốt',
  groupHorse: 'Tàn cuộc mã',
  groupCannon: 'Tàn cuộc pháo',
  groupChariot: 'Tàn cuộc xe',
  groupMixed: 'Mã tốt, xe pháo',
  introSource:
    'Kết quả theo danh sách các kết quả tiêu chuẩn trên Wikipedia tiếng Trung (象棋勝和定式, Tượng kỳ thắng hòa định thức), trích dẫn cuốn 象棋残局胜和定式 (2008) của Kim Khải Xương (金启昌) và Dương Điển (杨典). Các thế mà danh sách đó không đánh giá thì theo Wikipedia tiếng Anh. Các thế cờ là do chúng tôi soạn, và mọi kết quả đều được đối chiếu với kết quả chính xác của [chessdb.cn](https://www.chessdb.cn/), cơ sở dữ liệu cờ tướng trực tuyến của Trung Quốc, cho đúng thế cờ đó.',
  exerciseHeading: 'Thử một thế: mã đối một tượng',
  exerciseText:
    'Mã đối một tượng theo lệ là hòa: tượng đổi cánh nhanh hơn mã kịp cắt đường. Trong thế cờ này tượng bị kẹt ở một bên và Đỏ đi trước, như vậy là đủ. Cơ sở dữ liệu tàn cuộc cho Đỏ chiếu bí sau năm nước. Nước đầu tiên quyết định tất cả: hãy tìm điểm ngăn không cho tượng trở về được cánh bên kia.',
  exerciseCaption: 'Đỏ đi trước, chiếu bí sau năm nước.',
  exerciseButton: 'Chơi thử với máy',
  fortressHeading: 'Một điểm có thể biến hòa thành thắng',
  captionFortress: 'Hòa: mã và hai tượng trong pháo đài của chúng.',
  captionBroken: 'Thắng: vẫn những quân đó, một tượng ở g10.',
  oneStep:
    'Trong sơ đồ thứ nhất, mã đứng ở điểm tượng trước mặt tướng và hai tượng bảo vệ lẫn nhau, xe không có cách nào lọt qua. Trong sơ đồ thứ hai, con tượng ở g6 chuyển sang đứng ở g10, và xe thắng. Điều ngược lại cũng đúng: lùi ba tốt cao về sau một hàng thì thế thắng của chúng trước sĩ tượng toàn không còn nữa, vì khi đó hai trong ba tốt đứng ở những điểm mà tượng Đen với tới được.',
  ownHeading: 'Tự bày thế tàn cuộc của bạn',
  ownText:
    'Thế cờ nào cũng có thể luyện theo cách này. Bày thế cờ trong [trình sửa bàn cờ](/editor/xiangqi), chọn chơi để chiếu bí hay để giữ hòa và cầm bên nào, rồi bấm Play it out (nút chơi với máy, giao diện tiếng Anh).',
  ownButton: 'Mở trình sửa bàn cờ',
  tablebaseHeading: 'Tra cứu trong cơ sở dữ liệu tàn cuộc',
  tablebaseText:
    'Muốn biết kết quả chính xác của một thế cờ, hãy bấm Analysis board (bàn phân tích) trong trình sửa bàn cờ và mở Opening explorer (tra cứu khai cuộc) bên dưới bàn cờ. Khi trên bàn còn đủ ít quân, nó sẽ hiện Tablebase (cơ sở dữ liệu tàn cuộc): mọi nước đi hợp lệ cùng kết quả chính xác từ chessdb.cn, và còn bao nhiêu nước nữa thì chiếu bí.',
  tablebaseReach:
    'Cơ sở dữ liệu tàn cuộc bao quát tới đâu: chessdb.cn liệt kê 8.705 bảng tàn cuộc cờ tướng, tổng cộng khoảng 102 nghìn tỷ thế cờ ([danh sách bảng của họ](https://www.chessdb.cn/egtb_info.html), đọc ngày 7/10/2026). Phần lớn có tám hoặc chín quân. Bốn mươi bảng có mười hai quân, và một bảng có mười ba quân: ba tốt cùng sĩ tượng toàn đối sĩ tượng toàn. Mã pháo đối mã, cả hai bên đều có sĩ tượng toàn, cũng là mười ba quân nhưng không có trong bảng nào, nên thế đó vắng mặt trong bảng ở trên: các sách xếp nó là 例胜, nhưng cả cơ sở dữ liệu lẫn engine đều chưa xác nhận được.',
} satisfies Record<keyof typeof ENDGAME_PAGE_TEXT, string>;

// The six grades in glossary order: the grade with its Hán-Việt reading, and what it claims.
const GLOSSARY_VI: readonly [string, string][] = [
  ['必胜 (tất thắng)', 'Thắng từ bất kỳ thế nào với lực lượng này'],
  ['例胜 (lệ thắng)', 'Thắng bằng kỹ thuật tiêu chuẩn'],
  ['巧胜 (xảo thắng)', 'Thường là hòa; chỉ thắng ở một số thế nhất định'],
  ['难胜 (nan thắng)', 'Khó thắng, nhưng không có nghĩa là hòa'],
  ['例和 (lệ hòa)', 'Hòa bằng kỹ thuật phòng thủ tiêu chuẩn'],
  ['必和 (tất hòa)', 'Hòa từ bất kỳ thế nào'],
];

// Each table row by corpus id: the matchup, attacker first, and its key idea.
const ROW_VI: Record<string, { material: string; idea: string }> = {
  'high-soldier-vs-bare-general': {
    material: 'Tốt cao đối tướng đơn',
    idea: 'Một con tốt chưa xuống tới hàng cuối thắng được tướng đơn. Tướng Đỏ làm một nửa công việc bằng cách chiếm một cột mà tướng Đen không thể bước qua.',
  },
  'bottom-soldier-vs-bare-general': {
    material: 'Tốt lụt đối tướng đơn',
    idea: 'Ở hàng cuối, tốt chỉ đi ngang được, và một mình nó không thể ép chiếu bí.',
  },
  'high-soldier-vs-advisor': {
    material: 'Tốt cao đối một sĩ',
    idea: 'Một sĩ là đủ để giữ hòa trước một tốt cao.',
  },
  'high-soldier-vs-advisor-tricky': {
    material: 'Tốt cao đối một sĩ, tốt đã vào cung',
    idea: 'Tốt cao đối một sĩ thường là hòa, nhưng sẽ thắng khi tốt đã đứng sẵn trong cung và Đỏ được đi.',
  },
  'high-low-soldiers-vs-two-advisors': {
    material: 'Tốt cao và tốt thấp đối hai sĩ',
    idea: 'Một tốt cao cùng một tốt thấp thắng được hai sĩ.',
  },
  'two-soldiers-vs-two-advisors': {
    material: 'Hai tốt cao đối hai sĩ',
    idea: 'Riêng hai sĩ không giữ nổi hai tốt cao.',
  },
  'two-soldiers-vs-two-elephants': {
    material: 'Hai tốt cao đối hai tượng',
    idea: 'Riêng hai tượng cũng không giữ nổi hai tốt cao.',
  },
  'two-soldiers-vs-advisor-and-elephant': {
    material: 'Hai tốt cao đối sĩ và tượng',
    idea: 'Cặp sĩ tượng giữ được hòa ở chỗ hai sĩ hay hai tượng đều thua: sĩ che cung, tượng chặn đường tiến.',
  },
  'two-high-soldiers-vs-cannon': {
    material: 'Hai tốt cao đối pháo',
    idea: 'Một con pháo không có ngòi để nhảy qua thì không cản nổi hai tốt cao.',
  },
  'three-soldiers-vs-horse-and-two-advisors': {
    material: 'Ba tốt cao đối mã và hai sĩ',
    idea: 'Ba tốt cao cũng thắng được mã cùng hai sĩ.',
  },
  'three-soldiers-vs-cannon-and-two-elephants': {
    material: 'Ba tốt cao đối pháo và hai tượng',
    idea: 'Ba tốt cao cũng thắng được pháo cùng hai tượng.',
  },
  'three-soldiers-vs-full-defence': {
    material: 'Ba tốt cao đối sĩ tượng toàn',
    idea: 'Ba tốt cao phá được sĩ tượng toàn, điều mà một con xe đơn độc không làm được.',
  },
  'horse-vs-advisor': {
    material: 'Mã đối một sĩ',
    idea: 'Nếu thay sĩ bằng một tượng, cũng con mã đó chỉ hòa.',
  },
  'horse-vs-elephant': {
    material: 'Mã đối một tượng',
    idea: 'Một tượng giữ được hòa trước mã: tượng đổi cánh nhanh hơn mã kịp cắt đường.',
  },
  'horse-vs-elephant-zugzwang': {
    material: 'Mã đối một tượng, tượng bị kẹt ở một cánh',
    idea: 'Khi tượng bị kẹt ở một cánh và Đỏ được đi, mã cắt đường về cánh bên kia và thắng.',
  },
  'horse-vs-crossed-soldier': {
    material: 'Mã đối tốt đã qua sông',
    idea: 'Một tốt Đen đã qua sông là đủ để cầm chân một con mã đơn độc.',
  },
  'two-horses-vs-full-defence': {
    material: 'Hai mã đối sĩ tượng toàn',
    idea: 'Hai mã thắng được sĩ tượng toàn; một con xe, dù đáng giá hơn cả hai mã, lại không thắng được.',
  },
  'cannon-vs-bare-general': {
    material: 'Pháo đối tướng đơn',
    idea: 'Pháo cần một quân làm ngòi để nhảy qua mới ăn được quân, nên khi trên bàn không còn gì để dùng thì pháo không thể chiếu bí.',
  },
  'cannon-and-advisor-vs-two-advisors': {
    material: 'Pháo và sĩ đối hai sĩ',
    idea: 'Lấy sĩ nhà làm ngòi, pháo thắng được hai sĩ.',
  },
  'two-cannons-vs-two-elephants': {
    material: 'Hai pháo đối hai tượng',
    idea: 'Riêng hai pháo không phá nổi hai tượng.',
  },
  'two-cannons-advisor-vs-full-defence': {
    material: 'Hai pháo và sĩ đối sĩ tượng toàn',
    idea: 'Thêm một sĩ là hai pháo thắng được sĩ tượng toàn.',
  },
  'cannon-and-full-defence-vs-full-defence': {
    material: 'Pháo và sĩ tượng toàn đối sĩ tượng toàn',
    idea: 'Một con pháo có sĩ tượng toàn của mình hỗ trợ vẫn không phá nổi sĩ tượng toàn.',
  },
  'chariot-vs-three-defence': {
    material: 'Xe đối sĩ tượng thiếu một tượng',
    idea: 'Xe thắng được hàng phòng thủ khi đã thiếu một tượng.',
  },
  'chariot-vs-full-defence': {
    material: 'Xe đối sĩ tượng toàn',
    idea: 'Quân mạnh nhất trên bàn cờ một mình không phá nổi sĩ tượng toàn.',
  },
  'chariot-vs-full-defence-tricky': {
    material: 'Xe đối sĩ tượng toàn, tượng ở biên',
    idea: 'Sĩ tượng toàn chỉ giữ hòa khi thế trận vững. Khi cả hai tượng bị kẹt ở biên, xe thắng.',
  },
  'chariot-vs-horse-two-advisors': {
    material: 'Xe đối mã và hai sĩ',
    idea: 'Nếu thay hai sĩ bằng hai tượng, mã có thể dựng một pháo đài giữ hòa.',
  },
  'chariot-vs-horse-two-elephants-fortress': {
    material: 'Xe đối mã và hai tượng',
    idea: 'Pháo đài: mã đứng ở điểm tượng trước mặt tướng và hai tượng bảo vệ lẫn nhau. Giữ đúng như vậy, xe không có cách nào lọt qua.',
  },
  'chariot-vs-cannon-two-advisors': {
    material: 'Xe đối pháo và hai sĩ',
    idea: 'Pháo và hai sĩ giữ được hòa trước một con xe đơn độc.',
  },
  'chariot-vs-cannon-two-advisors-tricky': {
    material: 'Xe đối pháo và hai sĩ, sĩ ở vị trí gốc',
    idea: 'Khi cả hai sĩ ở hàng cuối và pháo đứng trước mặt tướng, xe thắng.',
  },
  'two-chariots-vs-chariot-full-defence': {
    material: 'Hai xe đối xe và sĩ tượng toàn',
    idea: 'Một con xe đứng sau sĩ tượng toàn cầm cự được trước hai xe.',
  },
  'chariot-vs-two-minor-pieces': {
    material: 'Xe đối mã và pháo',
    idea: 'Đen giữ hòa với pháo đứng ngay sau tướng nhà và mã tránh khỏi mọi điểm mà một nước xe tấn công được. Dịch pháo sang ngang một điểm là Đỏ chiếu bí sau 12 nước.',
  },
  'horse-and-soldier-vs-three-defence': {
    material: 'Mã và tốt đối sĩ tượng thiếu một tượng',
    idea: 'Mã và tốt thắng được hàng phòng thủ đã thiếu một tượng.',
  },
  'horse-and-soldier-vs-full-defence': {
    material: 'Mã và tốt đối sĩ tượng toàn',
    idea: 'Trước sĩ tượng toàn, cũng mã và tốt đó chỉ hòa. Quân phòng thủ thứ tư tạo nên toàn bộ khác biệt.',
  },
  'chariot-cannon-vs-chariot-center': {
    material: 'Xe pháo đối xe, xe Đỏ chiếm cột giữa',
    idea: 'Xe pháo thắng được một con xe đơn độc khi xe Đỏ chiếm cột giữa.',
  },
  'chariot-cannon-vs-chariot': {
    material: 'Xe pháo đối xe, xe Đen chiếm cột giữa',
    idea: 'Xe Đen chiếm cột giữa, ngang hàng với xe và pháo Đỏ, đủ thấp để giữ chân cột, nơi đòn chiếu bí 海底捞月 (hải để lao nguyệt, mò trăng đáy biển) được thực hiện. Cao hơn một hàng là Đỏ chiếu bí sau 17 nước.',
  },
};

const RESULT_VI: Record<EndgameTableResult, string> = {
  win: PAGE_VI.resultWin,
  draw: PAGE_VI.resultDraw,
  'tricky-win': PAGE_VI.resultTrickyWin,
  'hard-win': PAGE_VI.resultHardWin,
};

function buildDictionary(): Record<string, string> {
  const dict: Record<string, string> = {
    'Xiangqi players learning which endgames win and which draw, and anyone who wants to practise the standard positions against the computer.':
      'Người chơi cờ tướng muốn biết tàn cuộc nào thắng, tàn cuộc nào hòa, và những ai muốn luyện các thế tàn cuộc tiêu chuẩn với máy.',
  };
  for (const [key, vi] of Object.entries(PAGE_VI)) {
    dict[ENDGAME_PAGE_TEXT[key as keyof typeof ENDGAME_PAGE_TEXT].en] = vi;
  }
  ENDGAME_GRADE_GLOSSARY.forEach((entry, index) => {
    const vi = GLOSSARY_VI[index];
    if (!vi) return;
    dict[entry.grade.en] = vi[0];
    dict[entry.claim.en] = vi[1];
  });
  for (const row of ENDGAME_TABLE) {
    const vi = ROW_VI[row.id];
    if (!vi) continue;
    const href = endgameStudyHref(row.id);
    dict[`[${row.material.en}](${href})`] = `[${vi.material}](${href})`;
    dict[endgameDiagramLabel(row).en] = `${vi.material}: ${RESULT_VI[endgameTableResult(row.id)]}`;
    dict[endgameTableIdea(row).en] = vi.idea;
  }
  return dict;
}

export const TAN_CUOC_CO_TUONG_VI: Record<string, string> = buildDictionary();

export const tanCuocCoTuongArticle = deriveTranslation(xiangqiEndgamesArticle, {
  slug: 'tan-cuoc-co-tuong',
  sourceLang: 'vi',
  dict: TAN_CUOC_CO_TUONG_VI,
  overrides: {
    publishedAt: '2026-12-02',
    updatedAt: undefined,
    updateNote: undefined,
    // The English page predates the In short rule (2026-10-10) and has none;
    // this page is dated after it, so it carries its own, drawn from the body.
    tldr: [
      'Một con xe đơn độc thắng được hàng phòng thủ thiếu một tượng, nhưng chỉ hòa trước sĩ tượng toàn.',
      'Ba tốt cao hoặc hai mã phá được sĩ tượng toàn, điều mà một con xe không làm được.',
      'Cả 35 thế cờ trong bảng đều được đối chiếu với cơ sở dữ liệu tàn cuộc chessdb.cn và có thể luyện ngay với máy.',
    ],
  },
});
