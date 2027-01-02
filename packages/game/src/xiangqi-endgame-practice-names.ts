// What each /practice exercise is called in its set's list.
//
// The name states the result: "Horse beats one advisor", "One elephant holds a
// horse". Until 2027-01-01 it was the bare matchup ("A bare horse vs A bare
// advisor"), on the view that the result is the answer. It is not: the goal
// under the board already says win or hold, and what a learner takes away from
// an exercise is the sentence, so the list reads as the thing being learned.
//
// A draw is named from the defender's side, because the learner plays it.
//
// zh is machine translation in the endgame manuals' terms (胜, 守和, 高兵, 士象全),
// with 炮 written 砲 in zh-Hant as the rest of the shelf does.

import type { EndgameText } from './xiangqi-endgame-practice.js';

const name = (en: string, hans: string, hant: string): EndgameText => ({
  en,
  'zh-Hans': hans,
  'zh-Hant': hant,
});

export const XIANGQI_ENDGAME_PRACTICE_NAMES: Readonly<Record<string, EndgameText>> = {
  // ── Soldier ──
  'high-soldier-vs-bare-general': name(
    'High soldier beats a bare general',
    '高兵胜单将',
    '高兵勝單將',
  ),
  'high-soldier-vs-advisor-tricky': name(
    'High soldier in the palace beats one advisor',
    '高兵入九宫胜单士',
    '高兵入九宮勝單士',
  ),
  'soldier-vs-bare-general': name(
    'Crossed soldier beats a bare general',
    '过河兵胜单将',
    '過河兵勝單將',
  ),
  'high-low-soldiers-vs-two-advisors': name(
    'High and low soldier beat two advisors',
    '高低兵胜双士',
    '高低兵勝雙士',
  ),
  'reciprocal-zugzwang': name(
    'Two soldiers and an elephant beat two soldiers',
    '双兵相胜双卒',
    '雙兵相勝雙卒',
  ),
  'two-soldiers-vs-two-elephants': name(
    'Two high soldiers beat two elephants',
    '双高兵胜双象',
    '雙高兵勝雙象',
  ),
  'three-soldiers-vs-horse-and-two-advisors': name(
    'Three high soldiers beat a horse and two advisors',
    '三高兵胜马双士',
    '三高兵勝馬雙士',
  ),
  'general-and-soldier-zugzwang': name(
    'General and soldier beat a bare general',
    '帅兵胜单将',
    '帥兵勝單將',
  ),
  'two-soldiers-vs-bare-cannon': name(
    'Two high soldiers beat a bare cannon',
    '双高兵胜单炮',
    '雙高兵勝單砲',
  ),
  'soldier-vs-advisor': name(
    'Soldier, general and elephant beat one advisor',
    '帅兵相胜单士',
    '帥兵相勝單士',
  ),
  'two-high-soldiers-vs-cannon': name(
    'Two high soldiers beat a cannon beside its general',
    '双高兵胜将旁单炮',
    '雙高兵勝將旁單砲',
  ),
  'two-soldiers-vs-two-advisors': name(
    'Two high soldiers beat two advisors',
    '双高兵胜双士',
    '雙高兵勝雙士',
  ),
  'three-soldiers-vs-cannon-and-two-elephants': name(
    'Three high soldiers beat a cannon and two elephants',
    '三高兵胜炮双象',
    '三高兵勝砲雙象',
  ),
  'three-soldiers-vs-full-defence': name(
    'Three high soldiers beat the full defence',
    '三高兵胜士象全',
    '三高兵勝士象全',
  ),
  'high-soldier-vs-advisor': name(
    'One advisor holds a high soldier',
    '单士守和高兵',
    '單士守和高兵',
  ),
  'two-soldiers-vs-advisor-and-elephant': name(
    'Advisor and elephant hold two high soldiers',
    '单士象守和双高兵',
    '單士象守和雙高兵',
  ),

  // ── Chariot ──
  'chariot-cannon-vs-chariot-center': name(
    'Chariot and cannon with the middle file beat a chariot',
    '车炮占中路胜单车',
    '車砲佔中路勝單車',
  ),
  'chariot-vs-three-defence': name(
    'Chariot beats a defence missing one elephant',
    '单车胜单缺象',
    '單車勝單缺象',
  ),
  'chariot-vs-cannon-two-advisors-tricky': name(
    'Chariot beats a cannon with both advisors at home',
    '单车胜炮双士（双士在底线）',
    '單車勝砲雙士（雙士在底線）',
  ),
  'chariot-vs-full-defence-tricky': name(
    'Chariot beats the full defence, elephants on the edge',
    '单车胜士象全（双象在边）',
    '單車勝士象全（雙象在邊）',
  ),
  'chariot-vs-horse-two-elephants-broken': name(
    'Chariot beats a horse and two elephants, one misplaced',
    '单车胜马双象（一象失位）',
    '單車勝馬雙象（一象失位）',
  ),
  'chariot-vs-horse-two-advisors': name(
    'Chariot beats a horse and two advisors',
    '单车胜马双士',
    '單車勝馬雙士',
  ),
  'two-chariots-vs-two-horses-full-defence': name(
    'Two chariots beat two horses and the full defence',
    '双车胜双马士象全',
    '雙車勝雙馬士象全',
  ),
  'chariot-vs-full-defence': name(
    'Full defence holds a chariot',
    '士象全守和单车',
    '士象全守和單車',
  ),
  'chariot-vs-horse-two-elephants-fortress': name(
    'Horse and two elephants hold a chariot',
    '马双象守和单车',
    '馬雙象守和單車',
  ),
  'chariot-vs-cannon-two-advisors': name(
    'Cannon and two advisors hold a chariot',
    '炮双士守和单车',
    '砲雙士守和單車',
  ),
  'chariot-vs-two-minor-pieces': name(
    'Horse and cannon hold a chariot',
    '马炮守和单车',
    '馬砲守和單車',
  ),
  'chariot-cannon-vs-chariot': name(
    'Chariot on the middle file holds a chariot and cannon',
    '单车占中守和车炮',
    '單車佔中守和車砲',
  ),
  'chariot-cannon-full-vs-chariot-full': name(
    'Chariot and full defence hold a chariot and cannon',
    '车士象全守和车炮',
    '車士象全守和車砲',
  ),
  'two-chariots-vs-chariot-full-defence': name(
    'Chariot and full defence hold two chariots',
    '车士象全守和双车',
    '車士象全守和雙車',
  ),

  // ── Horse ──
  'horse-vs-elephant-zugzwang': name(
    'Horse beats an elephant caught on one flank',
    '单马胜单象（象困一侧）',
    '單馬勝單象（象困一側）',
  ),
  'horse-and-soldier-vs-three-defence': name(
    'Horse and soldier beat a defence missing one elephant',
    '马兵胜单缺象',
    '馬兵勝單缺象',
  ),
  'horse-vs-advisor': name('Horse beats one advisor', '单马胜单士', '單馬勝單士'),
  'two-horses-vs-full-defence': name(
    'Two horses beat the full defence',
    '双马胜士象全',
    '雙馬勝士象全',
  ),
  'horse-vs-elephant': name('One elephant holds a horse', '单象守和单马', '單象守和單馬'),
  'horse-vs-crossed-soldier': name(
    'Crossed soldier holds a horse',
    '过河卒守和单马',
    '過河卒守和單馬',
  ),
  'horse-and-soldier-vs-full-defence': name(
    'Full defence holds a horse and soldier',
    '士象全守和马兵',
    '士象全守和馬兵',
  ),

  // ── Cannon ──
  'cannon-and-advisor-vs-two-advisors': name(
    'Cannon and advisor beat two advisors',
    '炮仕胜双士',
    '砲仕勝雙士',
  ),
  'two-cannons-advisor-vs-full-defence': name(
    'Two cannons and an advisor beat the full defence',
    '双炮仕胜士象全',
    '雙砲仕勝士象全',
  ),
  'horse-cannon-vs-horse': name(
    'Horse and cannon beat a horse, full defence on both sides',
    '马炮胜单马（双方士象全）',
    '馬砲勝單馬（雙方士象全）',
  ),
  'two-cannons-vs-two-elephants': name(
    'Two elephants hold two cannons',
    '双象守和双炮',
    '雙象守和雙砲',
  ),
  'cannon-and-full-defence-vs-full-defence': name(
    'Full defence holds a cannon with its own full defence',
    '士象全守和炮仕相全',
    '士象全守和砲仕相全',
  ),
  'horse-cannon-vs-cannon': name(
    'Cannon holds a horse and cannon, full defence on both sides',
    '单炮守和马炮（双方士象全）',
    '單砲守和馬砲（雙方士象全）',
  ),

  // ── Not enough to win (off the page, still a study) ──
  'bottom-soldier-vs-bare-general': name(
    'Bare general holds a soldier on the last rank',
    '单将守和底兵',
    '單將守和底兵',
  ),
  'soldiers-five-on-last-rank': name(
    'Bare general holds five soldiers on the last rank',
    '单将守和五个底兵',
    '單將守和五個底兵',
  ),
  'cannon-vs-bare-general': name('Bare general holds a cannon', '单将守和单炮', '單將守和單砲'),
};

export function endgamePracticeName(id: string): EndgameText {
  const text = XIANGQI_ENDGAME_PRACTICE_NAMES[id];
  if (!text) throw new Error(`xiangqi endgame practice: no name for ${id}`);
  return text;
}
