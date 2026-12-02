// Pilotix extension — what the Pilotix mark on each line of ZR's « Swaps » list (zrrows.js) says, without the page: the
// tracking number read from a line, and the words of the mark from Pilotix's answer (suivi.zrSwapRows). Kept apart so the
// tests check it without a browser (test/zrrowsview.test.mjs).
// The owner's choice (2 Dec 2026): design 2 « Signé Pilotix » — the Pilotix logo, the answer in a bold word or two, then a
// few words; every mark the same width, so the logos make one straight line down ZR's list. A click opens the whole reason.
(() => {
  const WHOLE = /^[A-Z0-9][A-Z0-9-]{4,58}$/;
  /** ZR's tracking numbers: « 21-U9MAK589VM-ZR » (wilaya, code, ZR) */
  const ZR_TRACKING = /\b\d{1,2}-[A-Z0-9]{5,20}-ZR\b/;

  /** The tracking number of a line's first cell (« 21-U9MAK589VM-ZR »); '' when it holds none. */
  function tracking(text) {
    const t = String(text ?? '').trim().toUpperCase();
    if (WHOLE.test(t)) return t;
    const m = ZR_TRACKING.exec(t);
    return m ? m[0] : '';
  }

  const orders = (n) => `${n} commande${n > 1 ? 's' : ''}`;

  /**
   * What the mark of one line shows, from what is known of its parcel:
   *   { kind: 'load' }                     Pilotix is being asked
   *   { kind: 'off', message }             no Pilotix tab open in this Chrome (or logged out)
   *   { kind: 'err', message }             Pilotix did not answer
   *   { kind: 'row', row }                 Pilotix's answer for the line (suivi.zrSwapRows)
   * → { kind: 'load' | 'ok' | 'none' | 'no' | 'unk' | 'off' | 'err', status, detail, full, label }: the bold words, the
   * words after the line, the sentence a click opens (null: nothing more), and what a screen reader says.
   */
  function view(state) {
    // tiny: what the small mark of a narrow screen shows after its sign (its words stay in its label and card);
    // brief: the words after the line when they do not fit the mark (« 3 cmd », as Pilotix writes it in tight places)
    const done = (kind, status, detail, full, tiny = '', brief = '') => ({ kind, status, detail, full, tiny, brief, label: `Pilotix : ${status}${detail ? ` · ${detail}` : ''}` });
    if (!state || state.kind === 'load') return { ...done('load', '', '', null), label: 'Pilotix lit ce colis…' };
    if (state.kind === 'off') return done('off', 'Ouvrez Pilotix', '', String(state.message || 'Ouvrez Pilotix dans ce Chrome (et connectez-vous).'), '!');
    if (state.kind === 'err') return done('err', 'Pilotix ne répond pas', '', String(state.message || 'Pilotix ne répond pas.'), '!');
    const r = state.row;
    if (!r?.found) return done('unk', 'Pas dans vos colis', '', 'Ce colis n’est pas dans vos colis Pilotix : une autre boutique, ou un colis qui n’est pas à vous dans Suivi.', '?');
    if (!r.allowed) return done('no', 'Pas de swap', String(r.short || ''), String(r.why || 'Pilotix ne permet pas ce swap maintenant.'));
    const n = Math.max(0, Math.round(Number(r.waiting) || 0));
    const status = r.sameWilayaOnly ? 'Même wilaya' : 'Swap';
    const south = r.sameWilayaOnly ? ' ZR ne swappe ce colis que dans sa wilaya.' : '';
    if (!n) return done('none', status, '0 commande', `Swap possible, mais aucune commande confirmée ne demande exactement ce colis${r.sameWilayaOnly ? ' dans sa wilaya' : ''} : il revient au dépôt.`, '0', '0 cmd');
    return done('ok', status, orders(n), `${orders(n)} ${n > 1 ? 'attendent' : 'attend'} exactement ce colis.${south} Cliquez « Créer un swap » : la bulle Pilotix vous aide à remplir.`, String(n), `${n} cmd`);
  }

  /** What an error of the open Pilotix tab means for the marks: 'old' (no mark shown: that Pilotix does not know the
   *  marks yet, or this person does not swap — her role, or her rights in Utilisateurs › Rôles), 'off' (no Pilotix tab
   *  open, or logged out) or 'err'. */
  function trouble(message) {
    const m = String(message ?? '');
    if (/^Action refusée|^Accès refusé|n[’']a pas ce droit/i.test(m)) return 'old';
    if (/^Ouvrez Pilotix|connectez-vous|^Unauthorized|^Non connecté/i.test(m)) return 'off';
    return 'err';
  }

  globalThis.__pilotixZrRowsView = Object.freeze({ tracking, view, trouble, orders });
})();
