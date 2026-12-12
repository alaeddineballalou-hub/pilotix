// Pilot Comments: a comment deleted on Facebook or Instagram leaves Pilotix by itself, and one hidden directly on
// Facebook goes to « Masqués » (the owner, 12 Dec 2026, his choice 5). Facebook says it at once (its « feed » webhook),
// Instagram tells nobody: Pilotix asks again for its recent comments (cm.gone, the cm-sweep job).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, ServerHooks } from '../index';
import { parseMetaCommentChanges } from '../dellal-server';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(150));
});

/** A fake server: every Meta action is recorded; « cmExists » answers what `exists` says. */
function fakeServer(log: { action: string; args: any }[], exists?: (args: any) => unknown): ServerHooks {
  return {
    courier: async () => ({}),
    meta: async () => ({}),
    hashPassword: async (p) => p,
    dellal: async (action, args: any) => {
      log.push({ action, args });
      if (action === 'cmExists') return exists ? exists(args) : { checked: [], gone: [] };
      if (action === 'complete') return { content: [{ type: 'text', text: '{"intent":"other","reason":"rien"}' }], stop_reason: 'end_turn' };
      if (action === 'cmPost') return { caption: null, permalink: null };
      return { ok: true };
    },
  };
}

let n = 0;
const comment = (channel: 'facebook' | 'instagram', extra: Record<string, unknown> = {}) => ({
  channel,
  externalId: `gone_${channel}_${++n}`,
  postId: channel === 'facebook' ? '1029384756_950' : '17900000000000950',
  accountId: '1029384756',
  authorId: `g_${n}`,
  authorName: 'Client Test',
  text: 'ch7al ?',
  ...extra,
});
const feed = async (tab: 'todo' | 'all' | 'answered' | 'hidden') => (await call('cm.feed', await as(EMAILS.admin), { tab, limit: 200 })) as any;
const ids = async (tab: 'todo' | 'all' | 'answered' | 'hidden') => ((await feed(tab)).rows as any[]).map((r) => r.id as number);

test('Facebook « remove » / « hide » / « unhide » read from the page’s feed webhook; anything else is not a change', () => {
  const body = {
    object: 'page',
    entry: [
      {
        id: '1029384756',
        changes: [
          { field: 'feed', value: { item: 'comment', verb: 'remove', comment_id: 'c1', post_id: 'p1' } },
          { field: 'feed', value: { item: 'comment', verb: 'hide', comment_id: 'c2', post_id: 'p1' } },
          { field: 'feed', value: { item: 'comment', verb: 'unhide', comment_id: 'c3', post_id: 'p1' } },
          { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'c4', post_id: 'p1', message: 'salam' } },
          { field: 'feed', value: { item: 'reaction', verb: 'remove', post_id: 'p1' } },
          { field: 'feed', value: { item: 'comment', verb: 'edited', comment_id: 'c5', post_id: 'p1' } },
        ],
      },
    ],
  };
  assert.deepEqual(parseMetaCommentChanges(body), [
    { channel: 'facebook', externalId: 'c1', verb: 'remove' },
    { channel: 'facebook', externalId: 'c2', verb: 'hide' },
    { channel: 'facebook', externalId: 'c3', verb: 'unhide' },
  ]);
  assert.deepEqual(parseMetaCommentChanges({ object: 'instagram', entry: [{ changes: [{ field: 'comments', value: { id: 'x', verb: 'remove' } }] }] }), []);
});

test('deleted on Facebook: out of every tab at once (its replies too), never answered; the results still count it', async () => {
  const sys = await as(EMAILS.admin, fakeServer([]));
  const a: any = await call('cm.receive', sys, comment('facebook'));
  const reply: any = await call('cm.receive', sys, comment('facebook', { parentId: `gone_facebook_${n}` }));
  const b: any = await call('cm.receive', sys, comment('facebook'));
  assert.ok((await ids('todo')).includes(a.commentId));
  const before = (await feed('all')).counts;
  const r: any = await call('cm.changed', sys, { channel: 'facebook', externalId: `gone_facebook_${n - 2}`, verb: 'remove' });
  assert.equal(r.changed, 2, 'the comment and the reply under it');
  for (const tab of ['todo', 'all', 'answered', 'hidden'] as const) {
    assert.ok(!(await ids(tab)).includes(a.commentId), `not in « ${tab} »`);
    assert.ok(!(await ids(tab)).includes(reply.commentId), `its reply not in « ${tab} »`);
  }
  assert.ok((await ids('todo')).includes(b.commentId), 'another comment stays');
  const after = (await feed('all')).counts;
  assert.equal(after.all, before.all - 2);
  assert.equal(after.todo, before.todo - 2);
  // the agent never answers it, even pressed
  const out: any = await call('cm.run', sys, { id: a.commentId });
  assert.equal(out.status, null);
  // read twice: nothing more
  assert.equal(((await call('cm.changed', sys, { channel: 'facebook', externalId: `gone_facebook_${n - 2}`, verb: 'remove' })) as any).changed, 0);
  // still in the database, for the results
  assert.ok((await db.query('SELECT deleted_at FROM cm_comments WHERE id = $1', [a.commentId]))[0].deleted_at);
});

test('hidden directly on Facebook: in « Masqués », « Masqué directement sur Facebook »; Pilotix’s own « Masquer » is not taken for one', async () => {
  const sys = await as(EMAILS.admin, fakeServer([]));
  const a: any = await call('cm.receive', sys, comment('facebook'));
  await call('cm.changed', sys, { channel: 'facebook', externalId: `gone_facebook_${n}`, verb: 'hide' });
  const row = ((await feed('hidden')).rows as any[]).find((r) => r.id === a.commentId);
  assert.ok(row, 'in « Masqués »');
  assert.equal(row.hidden, true);
  assert.equal(row.metaHidden, true);
  assert.equal(row.status, 'hidden');
  assert.ok(!(await ids('todo')).includes(a.commentId), 'out of « À traiter »');
  // shown again on Facebook: as « Afficher » in Pilotix
  await call('cm.changed', sys, { channel: 'facebook', externalId: `gone_facebook_${n}`, verb: 'unhide' });
  const back = (await db.query('SELECT hidden, meta_hidden_at, status FROM cm_comments WHERE id = $1', [a.commentId]))[0];
  assert.equal(back.hidden, false);
  assert.equal(back.meta_hidden_at, null);
  assert.equal(back.status, 'ignored');
  // hidden on Facebook, then shown and hidden again from Pilotix: no longer « directement sur Facebook »
  await call('cm.changed', sys, { channel: 'facebook', externalId: `gone_facebook_${n}`, verb: 'hide' });
  await call('cm.hide', await as(EMAILS.admin, fakeServer([])), { id: a.commentId, hidden: false });
  await call('cm.hide', await as(EMAILS.admin, fakeServer([])), { id: a.commentId, hidden: true });
  assert.equal(((await feed('hidden')).rows as any[]).find((r) => r.id === a.commentId).metaHidden, false);
  // hidden by Pilotix (« Masquer »), then Meta's own « hide » comes back: not « directement sur Facebook »
  const b: any = await call('cm.receive', sys, comment('facebook'));
  await call('cm.hide', await as(EMAILS.admin, fakeServer([])), { id: b.commentId, hidden: true });
  await call('cm.changed', sys, { channel: 'facebook', externalId: `gone_facebook_${n}`, verb: 'hide' });
  const mine = ((await feed('hidden')).rows as any[]).find((r) => r.id === b.commentId);
  assert.equal(mine.metaHidden, false);
});

test('Instagram tells nobody: Pilotix asks again for its recent comments (the ones to answer first), a few each time; gone = out of Pilotix', async () => {
  const log: { action: string; args: any }[] = [];
  let goneId = '';
  const sys = await as(EMAILS.admin, fakeServer(log, (args: any) => ({ checked: args.comments.map((c: any) => c.id), gone: args.comments.map((c: any) => c.id).filter((id: string) => id === goneId) })));
  const a: any = await call('cm.receive', sys, comment('instagram'));
  goneId = `gone_instagram_${n}`;
  const b: any = await call('cm.receive', sys, comment('instagram'));
  const r: any = await call('cm.gone', sys, {});
  const asked = log.filter((l) => l.action === 'cmExists');
  assert.equal(asked.length, 1);
  assert.ok(asked[0].args.comments.some((c: any) => c.id === goneId && c.postId === '17900000000000950'), 'each with its post (checked before anything is called deleted)');
  assert.equal(r.gone, 1);
  assert.ok(!(await ids('all')).includes(a.commentId), 'the deleted one left');
  assert.ok((await ids('all')).includes(b.commentId), 'the other stays');
  // asked again within 5 minutes: nothing is asked
  log.length = 0;
  const again: any = await call('cm.gone', sys, {});
  assert.equal(again.checked, 0);
  assert.equal(log.filter((l) => l.action === 'cmExists').length, 0);
  // Meta did not answer (a limit, the network): nothing is deleted, nothing is marked asked
  await db.query(`UPDATE cm_comments SET gone_checked_at = NULL WHERE channel = 'instagram'`);
  const down = await as(EMAILS.admin, {
    ...fakeServer([]),
    dellal: async (action: string) => {
      if (action === 'cmExists') throw new Error('Instagram limite les demandes pour l’instant.');
      return { ok: true };
    },
  });
  const failed: any = await call('cm.gone', down, {});
  assert.match(String(failed.error), /limite/);
  assert.ok((await ids('all')).includes(b.commentId));
  // the preview in Claude never reaches Meta
  const preview: any = await call('cm.gone', await as(EMAILS.admin), {});
  assert.deepEqual(preview, { checked: 0, gone: 0 });
});
