import type { IncomingMessage, ServerResponse } from 'node:http';
import type { EmailLang } from '../email-layout.js';
import {
  type EmailPreferencePage,
  emailPageLanguage,
  type LanguageHints,
  languageHintsOrNull,
  writeEmailPreferencePage,
} from '../email-preference-page.js';
import {
  DM_EMAIL_UNSUBSCRIBE_PATH,
  dmEmailUnsubscribeSecret,
  verifyDmEmailUnsubscribeToken,
} from '../inbox-email-unsubscribe.js';
import * as persistence from '../persistence.js';
import { requireMethod } from './lib.js';

type Deps = {
  env?: Record<string, string | undefined>;
  isInitialized?: () => boolean;
  languageHints?: (userId: string) => Promise<LanguageHints | null>;
  updatePreference?: (
    userId: string,
    key: 'inboxEmail',
    value: false,
    at: Date,
  ) => Promise<{ id: string } | null>;
};

type Copy = {
  heading: string;
  confirm: string;
  stop: string;
  stopped: string;
  invalid: string;
  unavailable: string;
};

export const DM_STOP_PAGE_COPY: Record<EmailLang, Copy> = {
  en: {
    heading: 'Direct-message emails',
    confirm:
      'Turn off email notifications for direct messages? Other notifications will stay the same.',
    stop: 'Stop direct-message emails',
    stopped:
      'Direct-message emails are turned off. You can turn them on again in your account settings.',
    invalid:
      'This unsubscribe link is invalid. You can change email preferences in your account settings.',
    unavailable: 'Email preferences are temporarily unavailable. Please try again later.',
  },
  'zh-Hans': {
    heading: '私信邮件通知',
    confirm: '要关闭私信的邮件通知吗？其他通知保持不变。',
    stop: '停止私信邮件通知',
    stopped: '私信邮件通知已关闭。你可以在账号设置中重新开启。',
    invalid: '这个退订链接无效。你可以在账号设置中更改邮件通知。',
    unavailable: '暂时无法更改邮件设置，请稍后再试。',
  },
  'zh-Hant': {
    heading: '私訊郵件通知',
    confirm: '要關閉私訊的郵件通知嗎？其他通知保持不變。',
    stop: '停止私訊郵件通知',
    stopped: '私訊郵件通知已關閉。你可以在帳號設定中重新開啟。',
    invalid: '這個取消訂閱連結無效。你可以在帳號設定中更改郵件通知。',
    unavailable: '暫時無法更改郵件設定，請稍後再試。',
  },
};

export function createInboxEmailUnsubscribeRoute(deps: Deps = {}) {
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
      if (pathname !== DM_EMAIL_UNSUBSCRIBE_PATH) return false;
      if (!requireMethod(request, response, 'GET', 'POST')) return true;
      const secret = dmEmailUnsubscribeSecret(env);
      const tokens = parsedUrl.searchParams.getAll('t');
      const token = tokens.length === 1 ? tokens[0]! : null;
      const userId = verifyDmEmailUnsubscribeToken(token, secret);
      const lang = emailPageLanguage(
        userId ? await languageHintsOrNull(languageHints, userId) : null,
        request,
      );
      const copy = DM_STOP_PAGE_COPY[lang];
      const show = (status: number, body: string, action?: EmailPreferencePage['action']) => {
        writeEmailPreferencePage(response, status, lang, { title: copy.heading, body, action });
        return true;
      };
      if (!secret) return show(503, copy.unavailable);
      if (!userId || !token) return show(400, copy.invalid);
      if (request.method === 'GET') {
        // Link scanners may GET; confirmation never changes preferences.
        return show(200, copy.confirm, {
          label: copy.stop,
          path: DM_EMAIL_UNSUBSCRIBE_PATH,
          token,
        });
      }
      if (!isInitialized()) return show(503, copy.unavailable);
      // RFC 8058 senders POST without cookies or a session, using the signed
      // URL as authorization. Accept form/multipart bodies without parsing them.
      // A single-key update preserves every other preference. Unknown ids do
      // not create an account; repeated requests keep the preference disabled.
      const updated = await updatePreference(userId, 'inboxEmail', false, new Date());
      return updated ? show(200, copy.stopped) : show(400, copy.invalid);
    },
  };
}

export const tryHandle = createInboxEmailUnsubscribeRoute().tryHandle;
