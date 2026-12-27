/**
 * Hook consent prompt strings for the server and session form clients.
 * Kept separate from the UI dictionaries so the server can import it directly.
 */
export const hookConsentLocales = [
  'ar',
  'de',
  'en',
  'es',
  'fr',
  'gl',
  'he',
  'it',
  'ja',
  'ko',
  'nl',
  'pl',
  'pt-BR',
  'tr',
  'uk',
  'zh-CN',
  'zh-TW',
] as const;

export type HookConsentLocale = (typeof hookConsentLocales)[number];

export type HookConsentMessages = {
  title: string;
  request: string;
  action: string;
  reject: string;
  once: string;
  session: string;
  always: string;
  submit: string;
  denied: string;
  timeout: string;
  invalid: string;
};

const hookConsentI18n: Record<HookConsentLocale, HookConsentMessages> = {
  ar: {
    title: 'الموافقة مطلوبة',
    request: 'أطلب الموافقة على {operation}.',
    action: 'هذا الإجراء',
    reject: 'رفض',
    once: 'السماح مرة واحدة',
    session: 'السماح في هذه الجلسة',
    always: 'السماح دائمًا',
    submit: 'إرسال',
    denied: 'تم الرفض',
    timeout: 'انتهت المهلة',
    invalid: 'اختيار غير صالح',
  },
  de: {
    title: 'Freigabe erforderlich',
    request: 'Ich bitte um Freigabe für {operation}.',
    action: 'diese Aktion',
    reject: 'Ablehnen',
    once: 'Einmal erlauben',
    session: 'Für diese Sitzung erlauben',
    always: 'Immer erlauben',
    submit: 'Absenden',
    denied: 'Abgelehnt',
    timeout: 'Zeitüberschreitung',
    invalid: 'Ungültige Auswahl',
  },
  en: {
    title: 'Approval required',
    request: 'I request approval for {operation}.',
    action: 'this action',
    reject: 'Reject',
    once: 'Allow once',
    session: 'Allow for this session',
    always: 'Always allow',
    submit: 'Submit',
    denied: 'Denied',
    timeout: 'Timed out',
    invalid: 'Invalid selection',
  },
  es: {
    title: 'Aprobación requerida',
    request: 'Solicito aprobación para {operation}.',
    action: 'esta acción',
    reject: 'Rechazar',
    once: 'Permitir una vez',
    session: 'Permitir en esta sesión',
    always: 'Permitir siempre',
    submit: 'Enviar',
    denied: 'Denegado',
    timeout: 'Tiempo agotado',
    invalid: 'Selección no válida',
  },
  fr: {
    title: 'Approbation requise',
    request: "Je demande l'approbation pour {operation}.",
    action: 'cette action',
    reject: 'Rejeter',
    once: 'Autoriser une fois',
    session: 'Autoriser pour cette session',
    always: 'Toujours autoriser',
    submit: 'Envoyer',
    denied: 'Refusé',
    timeout: 'Délai dépassé',
    invalid: 'Sélection invalide',
  },
  gl: {
    title: 'Aprobación requirida',
    request: 'Solicito aprobación para {operation}.',
    action: 'esta acción',
    reject: 'Rexeitar',
    once: 'Permitir unha vez',
    session: 'Permitir nesta sesión',
    always: 'Permitir sempre',
    submit: 'Enviar',
    denied: 'Denegado',
    timeout: 'Tempo esgotado',
    invalid: 'Selección non válida',
  },
  he: {
    title: 'נדרש אישור',
    request: 'אני מבקש אישור עבור {operation}.',
    action: 'הפעולה הזו',
    reject: 'דחה',
    once: 'אשר פעם אחת',
    session: 'אשר בסשן הזה',
    always: 'אשר תמיד',
    submit: 'שלח',
    denied: 'נדחה',
    timeout: 'פסק הזמן',
    invalid: 'בחירה לא חוקית',
  },
  it: {
    title: 'Approvazione richiesta',
    request: "Richiedo l'approvazione per {operation}.",
    action: 'questa azione',
    reject: 'Rifiuta',
    once: 'Consenti una volta',
    session: 'Consenti in questa sessione',
    always: 'Consenti sempre',
    submit: 'Invia',
    denied: 'Negato',
    timeout: 'Tempo scaduto',
    invalid: 'Selezione non valida',
  },
  ja: {
    title: '承認が必要です',
    request: '{operation} の承認を求めています。',
    action: 'この操作',
    reject: '拒否',
    once: '今回のみ許可',
    session: 'このセッションで許可',
    always: '常に許可',
    submit: '送信',
    denied: '拒否されました',
    timeout: 'タイムアウトしました',
    invalid: '無効な選択です',
  },
  ko: {
    title: '승인 필요',
    request: '{operation}에 대한 승인을 요청합니다.',
    action: '이 작업',
    reject: '거부',
    once: '이번 한 번만 허용',
    session: '이 세션에서 허용',
    always: '항상 허용',
    submit: '제출',
    denied: '거부됨',
    timeout: '시간 초과',
    invalid: '잘못된 선택',
  },
  nl: {
    title: 'Goedkeuring vereist',
    request: 'Ik vraag goedkeuring voor {operation}.',
    action: 'deze actie',
    reject: 'Afwijzen',
    once: 'Eenmalig toestaan',
    session: 'Toestaan voor deze sessie',
    always: 'Altijd toestaan',
    submit: 'Verzenden',
    denied: 'Geweigerd',
    timeout: 'Tijd verstreken',
    invalid: 'Ongeldige selectie',
  },
  pl: {
    title: 'Wymagane zatwierdzenie',
    request: 'Proszę o zatwierdzenie: {operation}.',
    action: 'ta akcja',
    reject: 'Odrzuć',
    once: 'Zezwól raz',
    session: 'Zezwól w tej sesji',
    always: 'Zawsze zezwalaj',
    submit: 'Wyślij',
    denied: 'Odrzucono',
    timeout: 'Przekroczono limit czasu',
    invalid: 'Nieprawidłowy wybór',
  },
  'pt-BR': {
    title: 'Aprovação necessária',
    request: 'Solicito aprovação para {operation}.',
    action: 'esta ação',
    reject: 'Rejeitar',
    once: 'Permitir uma vez',
    session: 'Permitir nesta sessão',
    always: 'Permitir sempre',
    submit: 'Enviar',
    denied: 'Negado',
    timeout: 'Tempo esgotado',
    invalid: 'Seleção inválida',
  },
  tr: {
    title: 'Onay gerekli',
    request: '{operation} için onay istiyorum.',
    action: 'bu işlem',
    reject: 'Reddet',
    once: 'Bu seferlik izin ver',
    session: 'Bu oturumda izin ver',
    always: 'Her zaman izin ver',
    submit: 'Gönder',
    denied: 'Reddedildi',
    timeout: 'Süre doldu',
    invalid: 'Geçersiz seçim',
  },
  uk: {
    title: 'Потрібне схвалення',
    request: 'Прошу схвалити: {operation}.',
    action: 'ця дія',
    reject: 'Відхилити',
    once: 'Дозволити один раз',
    session: 'Дозволити в цій сесії',
    always: 'Завжди дозволяти',
    submit: 'Надіслати',
    denied: 'Відхилено',
    timeout: 'Час вичерпано',
    invalid: 'Недійсний вибір',
  },
  'zh-CN': {
    title: '需要批准',
    request: '请求批准：{operation}。',
    action: '此操作',
    reject: '拒绝',
    once: '允许一次',
    session: '在此会话中允许',
    always: '始终允许',
    submit: '提交',
    denied: '已拒绝',
    timeout: '已超时',
    invalid: '无效选择',
  },
  'zh-TW': {
    title: '需要核准',
    request: '請求核准：{operation}。',
    action: '此操作',
    reject: '拒絕',
    once: '允許一次',
    session: '在此工作階段中允許',
    always: '永遠允許',
    submit: '送出',
    denied: '已拒絕',
    timeout: '已逾時',
    invalid: '無效的選擇',
  },
};

const exactMessages = new Map<string, HookConsentMessages>(Object.entries(hookConsentI18n));
const lowercaseLocales = new Map<string, HookConsentLocale>(
  hookConsentLocales.map((locale) => [locale.toLowerCase(), locale]),
);

export const hookConsentMessages = (locale: string): HookConsentMessages => {
  const exact = exactMessages.get(locale);
  if (exact) return exact;
  const normalized = locale.trim().replace(/_/g, '-').toLowerCase();
  const matchedLocale = lowercaseLocales.get(normalized);
  if (matchedLocale) return hookConsentI18n[matchedLocale];
  const language = normalized.split('-')[0];
  const languageLocale = lowercaseLocales.get(language === 'pt' ? 'pt-br' : language === 'zh' ? 'zh-cn' : language);
  return languageLocale ? hookConsentI18n[languageLocale] : hookConsentI18n.en;
};
