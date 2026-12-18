// C-06f1: the limits of Management's forms (`web/pages/admin/*`) live once in `@pilotix/shared › ADMIN_LIMITS`; the
// server schemas (assign, admin, rights, livreur, suivi, users, stock) and the web forms read them. Same limits as
// before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_LIMITS, ADMIN_LIMITS } from '@pilotix/shared';
import { adminProcs } from '../modules/admin';
import { AreaIn } from '../modules/assign';
import { livreurProcs } from '../modules/livreur';
import { rightsProcs } from '../modules/rights';
import { stockProcs } from '../modules/stock';
import { suiviProcs } from '../modules/suivi';
import { usersProcs } from '../modules/users';

const L = ADMIN_LIMITS;
const s = (n: number) => 'a'.repeat(n);

test('ADMIN_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ADMIN_LIMITS)), {
    assign: { maxPerAgent: 500, offlineMin: 5, offlineMax: 240, rotationMinutesMin: 5, rotationMinutesMax: 10080, toLeadAfterMax: 10 },
    statusNameMax: 60,
    callHourMax: 24,
    // (oldHoursMax: new with « plus de 36 h », 18 Dec 2026)
    calls: { triesMax: 10, messageAtTryMax: 30, cancelAfterNoAnswerMax: 30, oldHoursMax: 336 },
    channelNameMin: 2,
    channelNameMax: 80,
    shopNameMax: 80,
    whatsappTemplateMax: 500,
    warehouse: { nameMin: 2, nameMax: 80, communeMax: 120, addressMax: 300 },
    feeGridNameMax: 60,
    customRoleNameMin: 2,
    customRoleNameMax: 40,
    livreurMessage: { labelMax: 40, textMax: 700 },
    suiviMotifMax: 80,
    teamNameMin: 2,
    teamNameMax: 120,
    batchWarnDaysMin: 1,
    batchWarnDaysMax: 365,
  });
});

test('Affectation (AreaIn) accepts each limit and refuses one past it', () => {
  const A = L.assign;
  const area = { mode: 'turn', by: 'all', excluded: [], max: 0, offlineMin: 15, sameClient: false, respectAccess: false, hideHistory: false, speedFirst: false };
  const rot = { on: true, statuses: [], minutes: 30, noCall: false, toLeadAfter: 0, setStatus: '', target: null };
  const ok = (over: object, r: object = {}) => AreaIn.safeParse({ ...area, ...over, rotation: { ...rot, ...r } }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ max: A.maxPerAgent }), true);
  assert.equal(ok({ max: A.maxPerAgent + 1 }), false);
  assert.equal(ok({ offlineMin: A.offlineMin }), true);
  assert.equal(ok({ offlineMin: A.offlineMin - 1 }), false);
  assert.equal(ok({ offlineMin: A.offlineMax }), true);
  assert.equal(ok({ offlineMin: A.offlineMax + 1 }), false);
  assert.equal(ok({}, { minutes: A.rotationMinutesMin }), true);
  assert.equal(ok({}, { minutes: A.rotationMinutesMin - 1 }), false);
  assert.equal(ok({}, { minutes: A.rotationMinutesMax }), true);
  assert.equal(ok({}, { minutes: A.rotationMinutesMax + 1 }), false);
  assert.equal(ok({}, { toLeadAfter: A.toLeadAfterMax }), true);
  assert.equal(ok({}, { toLeadAfter: A.toLeadAfterMax + 1 }), false);
});

test('Statuts: names and call hours', () => {
  const label = adminProcs['admin.statuses.setLabel'].input;
  assert.equal(label.safeParse({ key: 'new', label: { fr: s(L.statusNameMax), ar: s(L.statusNameMax) } }).success, true);
  assert.equal(label.safeParse({ key: 'new', label: { fr: s(L.statusNameMax + 1) } }).success, false);
  assert.equal(label.safeParse({ key: 'new', label: { ar: s(L.statusNameMax + 1) } }).success, false);
  const custom = adminProcs['admin.statuses.updateCustom'].input;
  const c = { key: 'c_test', track: 'conf', tone: 'info', behavesLike: 'busy' };
  assert.equal(custom.safeParse({ ...c, label: s(L.statusNameMax), ar: s(L.statusNameMax) }).success, true);
  assert.equal(custom.safeParse({ ...c, label: s(L.statusNameMax + 1) }).success, false);
  assert.equal(custom.safeParse({ ...c, label: 'ok', ar: s(L.statusNameMax + 1) }).success, false);
  const calls = adminProcs['admin.calls.save'].input;
  const call = (to: number) => calls.safeParse({ slots: [{ key: 'm', from: 0, to }], tries: 3, firstMinutes: 5, paceMinutes: 30, cancelAfterNoAnswer: 0 }).success;
  assert.equal(call(L.callHourMax), true);
  assert.equal(call(L.callHourMax + 1), false);
  const C = L.calls;
  const plan = (over: object) => calls.safeParse({ slots: [{ key: 'm', from: 0, to: 24 }], tries: 3, firstMinutes: 5, paceMinutes: 30, cancelAfterNoAnswer: 0, ...over }).success;
  assert.equal(plan({ tries: C.triesMax, messageAtTry: C.messageAtTryMax, cancelAfterNoAnswer: C.cancelAfterNoAnswerMax }), true);
  assert.equal(plan({ tries: C.triesMax + 1 }), false);
  assert.equal(plan({ messageAtTry: C.messageAtTryMax + 1 }), false);
  assert.equal(plan({ cancelAfterNoAnswer: C.cancelAfterNoAnswerMax + 1 }), false);
  assert.equal(plan({ oldHours: C.oldHoursMax }), true);
  assert.equal(plan({ oldHours: C.oldHoursMax + 1 }), false);
  assert.equal(plan({ oldHours: -1 }), false);
});

test('Canaux, Réglages, dépôts and fee grids: names', () => {
  const ch = adminProcs['admin.channels.save'].input;
  assert.equal(ch.safeParse({ kind: 'api', name: s(L.channelNameMin) }).success, true);
  assert.equal(ch.safeParse({ kind: 'api', name: s(L.channelNameMin - 1) }).success, false);
  assert.equal(ch.safeParse({ kind: 'api', name: s(L.channelNameMax) }).success, true);
  assert.equal(ch.safeParse({ kind: 'api', name: s(L.channelNameMax + 1) }).success, false);
  const shop = adminProcs['admin.shop.save'].input;
  assert.equal(shop.safeParse({ name: s(L.shopNameMax), fromWilayaId: 16, defaultCompanyId: null }).success, true);
  assert.equal(shop.safeParse({ name: s(L.shopNameMax + 1), fromWilayaId: 16, defaultCompanyId: null }).success, false);
  // Confirmation › Réglages: the agents' WhatsApp text (save and patch)
  assert.equal(shop.safeParse({ name: 'Boutique', fromWilayaId: 16, defaultCompanyId: null, whatsappTemplate: s(L.whatsappTemplateMax) }).success, true);
  assert.equal(shop.safeParse({ name: 'Boutique', fromWilayaId: 16, defaultCompanyId: null, whatsappTemplate: s(L.whatsappTemplateMax + 1) }).success, false);
  const patch = adminProcs['admin.shop.patch'].input;
  assert.equal(patch.safeParse({ whatsappTemplate: s(L.whatsappTemplateMax) }).success, true);
  assert.equal(patch.safeParse({ whatsappTemplate: s(L.whatsappTemplateMax + 1) }).success, false);
  const W = L.warehouse;
  const wh = (over: object) => adminProcs['admin.warehouses.save'].input.safeParse({ name: 'Dépôt', wilayaId: 16, ...over }).success;
  assert.equal(wh({ name: s(W.nameMin), commune: s(W.communeMax), address: s(W.addressMax) }), true);
  assert.equal(wh({ name: s(W.nameMin - 1) }), false);
  assert.equal(wh({ name: s(W.nameMax) }), true);
  assert.equal(wh({ name: s(W.nameMax + 1) }), false);
  assert.equal(wh({ commune: s(W.communeMax + 1) }), false);
  assert.equal(wh({ address: s(W.addressMax + 1) }), false);
  const grid = adminProcs['admin.fees.deleteGrid'].input;
  assert.equal(grid.safeParse({ name: s(L.feeGridNameMax) }).success, true);
  assert.equal(grid.safeParse({ name: s(L.feeGridNameMax + 1) }).success, false);
});

test('custom roles, livreur messages and Suivi motifs', () => {
  const role = rightsProcs['roles.custom.save'].input;
  assert.equal(role.safeParse({ name: s(L.customRoleNameMin), base: 'confirmation' }).success, true);
  assert.equal(role.safeParse({ name: s(L.customRoleNameMin - 1), base: 'confirmation' }).success, false);
  assert.equal(role.safeParse({ name: s(L.customRoleNameMax), base: 'confirmation' }).success, true);
  assert.equal(role.safeParse({ name: s(L.customRoleNameMax + 1), base: 'confirmation' }).success, false);
  const M = L.livreurMessage;
  const msg = (label: string, text: string) => livreurProcs['livreur.messagesSet'].input.safeParse({ messages: [{ id: 'm1', label, text }] }).success;
  assert.equal(msg(s(M.labelMax), s(M.textMax)), true);
  assert.equal(msg(s(M.labelMax + 1), 'ok'), false);
  assert.equal(msg('ok', s(M.textMax + 1)), false);
  const motifs = (fr: string, ar: string) => {
    const one = [{ key: 'k1', fr, ar, on: true }];
    return suiviProcs['suivi.motifsSet'].input.safeParse({ resolved: one, lost: one }).success;
  };
  assert.equal(motifs(s(L.suiviMotifMax), s(L.suiviMotifMax)), true);
  assert.equal(motifs(s(L.suiviMotifMax + 1), ''), false);
  assert.equal(motifs('ok', s(L.suiviMotifMax + 1)), false);
});

test('team members and stock lots', () => {
  const user = usersProcs['users.create'].input;
  const u = { email: 'a@example.com', password: 'Vert-Olive-Tasse-42', roles: ['confirmation'] };
  assert.equal(user.safeParse({ ...u, name: s(L.teamNameMin), phone: '0'.repeat(ACCOUNT_LIMITS.phoneMax) }).success, true);
  assert.equal(user.safeParse({ ...u, name: s(L.teamNameMin - 1) }).success, false);
  assert.equal(user.safeParse({ ...u, name: s(L.teamNameMax) }).success, true);
  assert.equal(user.safeParse({ ...u, name: s(L.teamNameMax + 1) }).success, false);
  assert.equal(user.safeParse({ ...u, name: 'Amina', phone: '0'.repeat(ACCOUNT_LIMITS.phoneMax + 1) }).success, false);
  const lots = stockProcs['stock.batchConfigSet'].input;
  assert.equal(lots.safeParse({ on: true, warnDays: L.batchWarnDaysMin }).success, true);
  assert.equal(lots.safeParse({ on: true, warnDays: L.batchWarnDaysMin - 1 }).success, false);
  assert.equal(lots.safeParse({ on: true, warnDays: L.batchWarnDaysMax }).success, true);
  assert.equal(lots.safeParse({ on: true, warnDays: L.batchWarnDaysMax + 1 }).success, false);
});
