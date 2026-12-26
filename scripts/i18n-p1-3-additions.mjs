/**
 * P1-3 多语言 · 新增键全集（6 语言）
 * ----------------------------------------------------------------
 * 来源：scan-html-i18n.mjs 的 HTML 扫描 + scan-hardcoded-i18n.mjs 的 TS 扫描
 *       + CDP 真机验收（切 zh/ja/es/fr/de 后残留的英文与原始 key 泄漏）。
 * 每条都对应一个真实可见的英文出口，键缺失时页面直接显示原始 key。
 *
 * 🔴 本文件是 public/i18n/*.json 相对 git HEAD 的**完整增量**
 *    （2026-10-15 用 scripts/_regen-additions.mjs 从 git 重建生成）。
 *    历史教训：新增键分散在「ADDITIONS + 若干临时脚本」两条路里写入，
 *    导致从干净基线无法重放词典。现在改为一处生成、一处应用。
 *
 * 用法：node scripts/i18n-apply-additions.mjs [--dry]
 *       —— 幂等；已存在的键会跳过。
 */

export const ADDITIONS = {
  // 12 条
  en: {
    mp: {
      coin_shop: 'Coin Shop',
      mp_daily_rank_elo: 'Elo ladder',
      mp_daily_foot_myjourney: 'My Journey',
      mp_daily_foot_worksheets: 'Worksheets',
      mp_me_privacy: 'Everything on this page lives only in this browser (localStorage). No account, no server, no tracking —',
      mp_me_foot_daily: 'Daily Hub',
      mp_me_foot_worksheets: 'Worksheets',
      mp_ws_btn_print: 'Print',
    },
    mg: {
      shared_lobby: 'Lobby',
      shared_hint: 'Hint',
      shared_notes: 'Notes',
      shared_auto_marks: 'Auto marks',
    },
  },
  // 12 条
  zh: {
    mp: {
      coin_shop: '金币商店',
      mp_daily_rank_elo: 'Elo 天梯',
      mp_daily_foot_myjourney: '我的旅程',
      mp_daily_foot_worksheets: '练习卷',
      mp_me_privacy: '此页所有内容仅存储在你的浏览器（localStorage）中。无账号、无服务器、无追踪 —— ',
      mp_me_foot_daily: '每日中心',
      mp_me_foot_worksheets: '练习卷',
      mp_ws_btn_print: '打印',
    },
    mg: {
      shared_lobby: '大厅',
      shared_hint: '提示',
      shared_notes: '备注',
      shared_auto_marks: '自动候选',
    },
  },
  // 12 条
  ja: {
    mp: {
      coin_shop: 'コインショップ',
      mp_daily_rank_elo: 'Elo ラダー',
      mp_daily_foot_myjourney: 'マイジャーニー',
      mp_daily_foot_worksheets: 'ワークシート',
      mp_me_privacy: 'このページのすべてのデータはこのブラウザ（localStorage）にのみ保存されます。アカウント不要・追跡なし —— ',
      mp_me_foot_daily: 'デイリーセンター',
      mp_me_foot_worksheets: 'ワークシート',
      mp_ws_btn_print: '印刷',
    },
    mg: {
      shared_lobby: 'ロビー',
      shared_hint: 'ヒント',
      shared_notes: 'メモ',
      shared_auto_marks: '自動候補',
    },
  },
  // 12 条
  es: {
    mp: {
      coin_shop: 'Tienda de monedas',
      mp_daily_rank_elo: 'Escalera Elo',
      mp_daily_foot_myjourney: 'Mi Viaje',
      mp_daily_foot_worksheets: 'Fichas',
      mp_me_privacy: 'Todo en esta página vive solo en este navegador (localStorage). Sin cuenta, sin servidor, sin seguimiento — ',
      mp_me_foot_daily: 'Centro Diario',
      mp_me_foot_worksheets: 'Fichas',
      mp_ws_btn_print: 'Imprimir',
    },
    mg: {
      shared_lobby: 'Sala',
      shared_hint: 'Pista',
      shared_notes: 'Notas',
      shared_auto_marks: 'Auto candidatos',
    },
  },
  // 12 条
  fr: {
    mp: {
      coin_shop: 'Boutique de pièces',
      mp_daily_rank_elo: 'Échelle Elo',
      mp_daily_foot_myjourney: 'Mon Parcours',
      mp_daily_foot_worksheets: 'Fiches',
      mp_me_privacy: 'Tout sur cette page ne vit que dans ce navigateur (localStorage). Pas de compte, pas de serveur, pas de suivi — ',
      mp_me_foot_daily: 'Centre Quotidien',
      mp_me_foot_worksheets: 'Fiches',
      mp_ws_btn_print: 'Imprimer',
    },
    mg: {
      shared_lobby: 'Salon',
      shared_hint: 'Indice',
      shared_notes: 'Notes',
      shared_auto_marks: 'Candidats auto',
    },
  },
  // 12 条
  de: {
    mp: {
      coin_shop: 'Münz-Shop',
      mp_daily_rank_elo: 'Elo-Leiter',
      mp_daily_foot_myjourney: 'Meine Reise',
      mp_daily_foot_worksheets: 'Arbeitsblätter',
      mp_me_privacy: 'Alles auf dieser Seite lebt nur in diesem Browser (localStorage). Kein Konto, kein Server, kein Tracking — ',
      mp_me_foot_daily: 'Tageszentrum',
      mp_me_foot_worksheets: 'Arbeitsblätter',
      mp_ws_btn_print: 'Drucken',
    },
    mg: {
      shared_lobby: 'Lobby',
      shared_hint: 'Hinweis',
      shared_notes: 'Notizen',
      shared_auto_marks: 'Auto-Kandidaten',
    },
  },
};
