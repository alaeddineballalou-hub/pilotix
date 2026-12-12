// Paie et tarifs (owner, 7 Dec 2026): « only admins or the admin give him access can do it ». The admin chooses who
// manages the pay; that person runs the fee templates, who is on which, and the paying — never his own pay, never an
// admin's; everyone else is refused, and only the admin edits the list.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN } from '@pilotix/shared';
import { call, Ctx } from '../index';
import { EMAILS, setup } from './harness';

let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ as } = await setup(251));
});

const plan = (rate: number) => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: 'confirmation' as const, method: 'fixed' as const, trigger: 'delivered' as const, rate });

test('pay managers: the admin chooses them; they manage everyone else’s pay, never their own or an admin’s', async () => {
  const admin = await as(EMAILS.admin);
  const vendeur = await as(EMAILS.vendeur);
  const conf = await as(EMAILS.conf);
  const vid = vendeur.session.profile.id;
  const cid = conf.session.profile.id;
  const aid = admin.session.profile.id;

  // nobody but the admin before he chooses
  await assert.rejects(call('pay.board', vendeur, {}), /administrateur/);
  await assert.rejects(call('management.plans', vendeur, {}), /administrateur/);
  assert.equal((await call('me.get', vendeur, {})).canPay, false);
  assert.equal((await call('me.get', admin, {})).canPay, true);

  // only the admin edits the list
  await assert.rejects(call('pay.accessSet', vendeur, { personId: vid, on: true }));
  await assert.rejects(call('pay.accessSet', admin, { personId: aid, on: true }), /administrateur/);
  await call('pay.accessSet', admin, { personId: vid, on: true });
  assert.ok((await call('pay.access', admin, {})).people.find((p: any) => p.id === vid).on);
  assert.equal((await call('me.get', vendeur, {})).canPay, true);

  // the templates and who is on which
  const { id } = await call('management.planSave', vendeur, { kind: 'agent', name: 'Conf 90', configuration: plan(90) });
  await call('pay.assign', vendeur, { personId: cid, task: 'confirmation', planId: id });
  const board = await call('pay.board', vendeur, {});
  assert.ok(board.people.some((p: any) => p.id === cid));
  assert.ok(!board.people.some((p: any) => p.id === vid), 'never his own row');
  assert.ok(!board.people.some((p: any) => p.id === aid), 'never an admin’s row');
  await assert.rejects(call('pay.assign', vendeur, { personId: vid, task: 'confirmation', planId: id }), /propre paie/);
  await assert.rejects(call('pay.person', vendeur, { personId: aid }), /administrateur/);
  // he prepares the pay, the admin alone sends it (the owner, 12 Dec 2026: « just admin send money to all team not chef
  // manager »): no « Payer », no cancelling a payment — refused before anything runs
  await assert.rejects(call('pay.pay', vendeur, { kind: 'pay', personId: cid, caisse: 'main', amount: 1 }), /Accès refusé/);
  await assert.rejects(call('pay.pay', vendeur, { kind: 'acompte', requestId: 1, caisse: 'main', amount: 1 }), /Accès refusé/);
  await assert.rejects(call('pay.cancel', vendeur, { paymentId: 1 }), /Accès refusé/);
  // the admin still sees everyone
  assert.ok((await call('pay.board', admin, {})).people.some((p: any) => p.id === cid));

  // anyone else: refused
  await assert.rejects(call('pay.board', conf, {}), /administrateur/);
  await assert.rejects(call('management.planSave', conf, { kind: 'agent', name: 'X', configuration: plan(1) }), /administrateur/);

  // taken back
  await call('pay.accessSet', admin, { personId: vid, on: false });
  await assert.rejects(call('pay.board', vendeur, {}), /administrateur/);
});
