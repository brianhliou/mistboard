import type { IncomingMessage, ServerResponse } from 'node:http';
import { emailActionSecret } from '../email-action-token.js';
import type { EmailLang } from '../email-layout.js';
import {
  emailPageLanguage,
  type LanguageHints,
  languageHintsOrNull,
  localizedHome,
  writeEmailPreferencePage,
} from '../email-preference-page.js';
import * as persistence from '../persistence.js';
import {
  signWeeklyEmailToken,
  verifyWeeklyEmailToken,
  WEEKLY_EMAIL_RESTART_PATH,
  WEEKLY_EMAIL_STOP_PATH,
} from '../weekly-email-links.js';
import { requireMethod } from './lib.js';

type Deps = {
  env?: Record<string, string | undefined>;
  isInitialized?: () => boolean;
  languageHints?: (userId: string) => Promise<LanguageHints | null>;
  updatePreference?: (
    userId: string,
    key: 'weeklyEmail',
    value: boolean,
    at: Date,
  ) => Promise<{ id: string } | null>;
};

type Text = { title: string; body: string };
type Copy = {
  ask: Text & { button: string; keep: string };
  stopped: Text & { button: string };
  restarted: Text;
  invalid: Text;
  unavailable: Text;
};

export const WEEKLY_STOP_PAGE_COPY: Record<EmailLang, Copy> = {
  en: {
    ask: {
      title: 'Stop the weekly email?',
      body: 'This turns off the weekly email only. Sign-in codes still come, and emails about your games and messages stay as you set them.',
      button: 'Stop the weekly email',
      keep: 'Keep it',
    },
    stopped: {
      title: 'The weekly email is off',
      body: 'Everything else is unchanged. You can turn it back on here or in your account settings at any time.',
      button: 'Turn it back on',
    },
    restarted: {
      title: 'The weekly email is back on',
      body: 'You can stop it any time, from the link in each email or in your account settings.',
    },
    invalid: {
      title: 'This link does not work',
      body: 'You can turn the weekly email on or off in your account settings.',
    },
    unavailable: {
      title: 'Please try again later',
      body: 'Email settings are temporarily unavailable, and nothing has changed.',
    },
  },
  'zh-Hans': {
    ask: {
      title: '停止每周邮件？',
      body: '这只会关闭每周邮件。登录验证码仍会照常发送，有关你的对局和私信的邮件保持你原来的设置。',
      button: '停止每周邮件',
      keep: '继续接收',
    },
    stopped: {
      title: '每周邮件已关闭',
      body: '其他设置都没有改变。你可以随时在这里或账号设置中重新开启。',
      button: '重新开启',
    },
    restarted: {
      title: '每周邮件已重新开启',
      body: '你可以随时停止接收：点击每封邮件中的链接，或前往账号设置。',
    },
    invalid: {
      title: '这个链接无效',
      body: '你可以在账号设置中开启或关闭每周邮件。',
    },
    unavailable: {
      title: '请稍后再试',
      body: '暂时无法更改邮件设置，你的设置没有改变。',
    },
  },
  'zh-Hant': {
    ask: {
      title: '停止每週郵件？',
      body: '這只會關閉每週郵件。登入驗證碼仍會照常寄送，有關你的對局和私訊的郵件保持你原來的設定。',
      button: '停止每週郵件',
      keep: '繼續接收',
    },
    stopped: {
      title: '每週郵件已關閉',
      body: '其他設定都沒有改變。你可以隨時在這裡或帳號設定中重新開啟。',
      button: '重新開啟',
    },
    restarted: {
      title: '每週郵件已重新開啟',
      body: '你可以隨時停止接收：點擊每封郵件中的連結，或前往帳號設定。',
    },
    invalid: {
      title: '這個連結無效',
      body: '你可以在帳號設定中開啟或關閉每週郵件。',
    },
    unavailable: {
      title: '請稍後再試',
      body: '暫時無法更改郵件設定，你的設定沒有改變。',
    },
  },
};

/**
 * Stop and restart for the weekly email, reached from the email with no sign-in.
 * - GET on the stop path only asks: mail scanners open every link.
 * - POST on the stop path only ever stops, whatever the body says, because a
 *   mail provider's one-click button posts there on its own.
 * - Turning it back on needs the restart path and a restart token, which only
 *   the page shown after stopping carries.
 */
export function createWeeklyEmailRoute(deps: Deps = {}) {
  const env = deps.env ?? process.env;
  const isInitialized = deps.isInitialized ?? persistence.isInitialized;
  const updatePreference = deps.updatePreference ?? persistence.updateUserAccountPreference;
  const languageHints =
    deps.languageHints ??
    (async (userId: string) =>
      persistence.isInitialized() ? persistence.findUserLanguageHints(userId) : null);
  return {
    async tryHandle(
      _ctx: unknown,
      request: IncomingMessage,
      response: ServerResponse,
      pathname: string,
      parsedUrl: URL,
    ): Promise<boolean> {
      if (pathname !== WEEKLY_EMAIL_STOP_PATH && pathname !== WEEKLY_EMAIL_RESTART_PATH) {
        return false;
      }
      const restart = pathname === WEEKLY_EMAIL_RESTART_PATH;
      if (!requireMethod(request, response, 'GET', 'POST')) return true;
      if (restart && request.method === 'GET') {
        // Reached only by reopening the address bar after a restart.
        response.writeHead(303, { location: '/account/settings/notifications' });
        response.end();
        return true;
      }
      const secret = emailActionSecret(env);
      const tokens = parsedUrl.searchParams.getAll('t');
      const token = tokens.length === 1 ? tokens[0]! : null;
      const userId = verifyWeeklyEmailToken(restart ? 'restart' : 'stop', token, secret);
      const lang = emailPageLanguage(
        userId ? await languageHintsOrNull(languageHints, userId) : null,
        request,
      );
      const copy = WEEKLY_STOP_PAGE_COPY[lang];
      if (!secret) {
        writeEmailPreferencePage(response, 503, lang, copy.unavailable);
        return true;
      }
      if (!userId || !token) {
        writeEmailPreferencePage(response, 400, lang, copy.invalid);
        return true;
      }
      if (request.method === 'GET') {
        writeEmailPreferencePage(response, 200, lang, {
          ...copy.ask,
          action: { label: copy.ask.button, path: WEEKLY_EMAIL_STOP_PATH, token },
          secondary: { label: copy.ask.keep, href: localizedHome(lang) },
        });
        return true;
      }
      if (!isInitialized()) {
        writeEmailPreferencePage(response, 503, lang, copy.unavailable);
        return true;
      }
      // One key, so sign-in codes and every other email stay as they are.
      if (!(await updatePreference(userId, 'weeklyEmail', restart, new Date()))) {
        writeEmailPreferencePage(response, 400, lang, copy.invalid);
        return true;
      }
      writeEmailPreferencePage(
        response,
        200,
        lang,
        restart
          ? copy.restarted
          : {
              ...copy.stopped,
              action: {
                label: copy.stopped.button,
                path: WEEKLY_EMAIL_RESTART_PATH,
                token: signWeeklyEmailToken('restart', userId, secret),
              },
            },
      );
      return true;
    },
  };
}

export const tryHandle = createWeeklyEmailRoute().tryHandle;
