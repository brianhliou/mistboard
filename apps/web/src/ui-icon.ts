// House UI icon set: professional line glyphs from Lucide (MIT-licensed,
// designer-drawn), rendered as inline SVG that inherits `currentColor`. This
// replaces the dobutsu mascot PNGs with one factory — `buildUiIcon(name)` — so
// the whole app speaks one icon language and a new icon is a one-line map entry.
// Sizing/colour is the consumer's job via CSS (see ui-icon.css); the glyph
// tints to the surrounding text colour, so no per-theme asset variants.
import {
  ArrowUp,
  Ban,
  Bell,
  Bookmark,
  BookOpen,
  Bot,
  ChartNoAxesColumnIncreasing,
  ChessKnight,
  Crown,
  createElement,
  FileText,
  Flag,
  Flame,
  GraduationCap,
  Handshake,
  Heart,
  type IconNode,
  Info,
  Link,
  Lock,
  Mail,
  MapPin,
  Megaphone,
  MessageSquare,
  MessagesSquare,
  MoveDownRight,
  MoveUpRight,
  Newspaper,
  Puzzle,
  RadioTower,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  Store,
  Swords,
  TrendingUp,
  Trophy,
  User,
  UserPlus,
  Users,
  Zap,
} from 'lucide';
import './ui-icon.css';
import type { AnnouncementKind } from './announcements.js';
import { TRANSLATE_ICON_PATH } from './translate-icon.js';

export type UiIconName =
  | 'account-offer-keep'
  | 'account-offer-progress'
  | 'account-offer-review'
  | 'achievement-bot-ladder'
  | 'achievement-first-game'
  | 'achievement-fog-chess'
  | 'achievement-fog-xiangqi'
  | 'achievement-forum'
  | 'achievement-lock'
  | 'achievement-puzzle'
  | 'achievement-rated'
  | 'achievement-versus'
  | 'achievement-wins'
  | 'announcement-release'
  | 'announcement-article'
  | 'announcement-status'
  | 'announcement-update'
  | 'challenge-friend'
  | 'correspondence'
  | 'create-topic'
  | 'event-broadcast'
  | 'event-tournament'
  | 'featured-channel'
  | 'find-opponent'
  | 'forum-topic'
  | 'invite-link'
  | 'language'
  | 'next-level'
  | 'notification'
  | 'play-engine'
  | 'play-game'
  | 'search'
  | 'player-human'
  | 'profile-achievements'
  | 'profile-block'
  | 'profile-coach'
  | 'profile-edit'
  | 'profile-follow'
  | 'profile-location'
  | 'profile-message'
  | 'profile-report'
  | 'profile-saved'
  | 'profile-search'
  | 'profile-study'
  | 'rating-down'
  | 'rating-up'
  | 'puzzle-rating'
  | 'puzzle-storm'
  | 'puzzle-streak'
  | 'store'
  | 'support'
  | 'title-champion';

// Semantic app concept → Lucide glyph. Keep the mapping here, not at call sites,
// so the icon language is swappable in one place.
const UI_ICON_NODES: Record<UiIconName, IconNode> = {
  // The /account sign-in offer's three rows (#1449).
  'account-offer-keep': FileText,
  'account-offer-progress': ChartNoAxesColumnIncreasing,
  'account-offer-review': TrendingUp,
  // Achievement glyphs, keyed by the definition's icon (@mistboard/game
  // achievements.ts) as `achievement-<icon>`.
  'achievement-bot-ladder': Bot,
  'achievement-first-game': ChessKnight,
  // No Lucide glyph: the fog legacy badges use their variant markers in
  // shields, with PNGs painted over currentColor by ui-icon.css.
  'achievement-fog-chess': [],
  'achievement-fog-xiangqi': [],
  'achievement-forum': MessageSquare,
  'achievement-lock': Lock,
  'achievement-puzzle': Puzzle,
  'achievement-rated': TrendingUp,
  'achievement-versus': Handshake,
  'achievement-wins': Trophy,
  'announcement-release': Megaphone,
  'announcement-article': Newspaper,
  'announcement-status': Info,
  'announcement-update': Sparkles,
  'challenge-friend': Swords,
  correspondence: Mail,
  'create-topic': SquarePen,
  'event-broadcast': RadioTower,
  'event-tournament': Trophy,
  'featured-channel': Crown,
  'find-opponent': Users,
  'forum-topic': MessagesSquare,
  'invite-link': Link,
  // Material's filled 文A (translate-icon.ts), not a globe: a globe reads as
  // region or website. Lucide's outline Languages looked thin beside it.
  language: [['path', { d: TRANSLATE_ICON_PATH, fill: 'currentColor', stroke: 'none' }]],
  'next-level': ArrowUp,
  notification: Bell,
  'play-engine': Bot,
  'play-game': Swords,
  search: Search,
  'player-human': User,
  // The profile page: its actions, bio panel and rating arrows.
  'profile-achievements': Trophy,
  'profile-block': Ban,
  'profile-coach': GraduationCap,
  'profile-edit': Settings,
  'profile-follow': UserPlus,
  'profile-location': MapPin,
  'profile-message': MessageSquare,
  'profile-report': Flag,
  'profile-saved': Bookmark,
  'profile-search': Search,
  'profile-study': BookOpen,
  'rating-down': MoveDownRight,
  'rating-up': MoveUpRight,
  // The profile's puzzle rail, lichess style: a puzzle piece for each
  // variant's puzzle rating, a bolt for Storm, a flame for Streak.
  'puzzle-rating': Puzzle,
  'puzzle-storm': Zap,
  'puzzle-streak': Flame,
  store: Store,
  support: Heart,
  'title-champion': Crown,
};

export function buildUiIcon(name: UiIconName, className = ''): SVGElement {
  const svg = createElement(UI_ICON_NODES[name]);
  svg.classList.add('ui-icon', `ui-icon-${name}`);
  for (const extra of className.split(' ')) {
    if (extra) svg.classList.add(extra);
  }
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  return svg;
}

export function uiIconForAnnouncementKind(kind: AnnouncementKind): UiIconName {
  // One glyph per kind: four kinds sharing two glyphs made a release and an
  // update indistinguishable in the feed's marker column.
  switch (kind) {
    case 'release':
      return 'announcement-release';
    case 'update':
      return 'announcement-update';
    case 'article':
      return 'announcement-article';
    case 'status':
      return 'announcement-status';
  }
}
