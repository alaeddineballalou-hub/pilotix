// « Boutiques » in a person's form: « + Nouveau », and « Modifier » since 19 Dec 2026 (the owner: « I should be able to add
// it in edit […] we can share employees »). The owner's boutiques where the person works: ticked, they are added there
// with the form's roles and the password they have; unticked, their account there is closed. Saved right after the form
// (users.setBoutiques), each boutique answering for itself.
import { payTasksIn, planShown, type PayTask, type Profile, type Role } from '@pilotix/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAllMode } from '../../layout/AllBoutiques';
import { BoutiqueLogo } from '../../layout/Boutiques';
import { type Out, rpc } from '../../lib/backend';
import { useRpc } from '../../lib/query';
import { toast } from '../../ui/toast';
import { PlanSelect } from './bits';

type Place = Out<'users.inBoutiques'>[number];

/** The ticks of one form. `open`: this form may have them (an administrator, not for himself); `user` null: a new person. */
export function usePersonBoutiques(user: Profile | null, open: boolean, roles: Role[]) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const all = useAllMode();
  const on = open && all.can;
  const q = useRpc('users.inBoutiques', { id: user?.id ?? null }, { enabled: on });
  const places = on && !q.isPlaceholderData ? (q.data ?? []) : [];
  /** the boutiques whose tick was changed */
  const [flips, setFlips] = useState<number[]>([]);
  const [picks, setPicks] = useState<Record<string, number | null>>({});
  const changed = places.filter((p) => flips.includes(p.id));
  const adds = changed.filter((p) => !p.in);
  const removes = changed.filter((p) => p.in);
  /** the jobs that need one of that boutique's own pay plans */
  const needs = (p: Place) => payTasksIn('store', roles).filter((k) => !p.has.includes(k) && p.plans.some((x) => x.task === k));
  const planIn = (p: Place, k: PayTask) => picks[`${p.id}:${k}`] ?? planShown(k, { need: true, current: [], plans: p.plans });
  return {
    on,
    boutiques: all.boutiques,
    places,
    adds,
    removes,
    needs,
    planIn,
    pickPlan: (p: Place, k: PayTask, id: number | null) => setPicks((x) => ({ ...x, [`${p.id}:${k}`]: id })),
    flip: (id: number) => setFlips((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id])),
    ticked: (p: Place) => p.in !== flips.includes(p.id),
    /** the pay plans still to pick, said with the form's own */
    missing: adds.flatMap((p) => needs(p).filter((k) => !planIn(p, k)).map((k) => `${t(`paie.tasks.${k}`)} (${p.name})`)),
    /** after the form is saved: `id` the person here */
    save: async (id: number, name: string) => {
      if (!changed.length) return;
      const done = await rpc('users.setBoutiques', {
        id,
        add: adds.map((p) => ({
          shop: p.id,
          plans: needs(p).flatMap((task) => {
            const planId = planIn(p, task);
            return planId ? [{ task, planId }] : [];
          }),
        })),
        remove: removes.map((p) => p.id),
      });
      void qc.invalidateQueries();
      const list = (did: 'add' | 'remove') => done.filter((x) => x.ok && x.did === did).map((x) => x.name).join(', ');
      if (list('add')) toast(t('admin.users.addedIn', { name, list: list('add') }), 'ok', 6000);
      if (list('remove')) toast(t('admin.users.removedFrom', { name, list: list('remove') }), 'ok', 6000);
      for (const x of done.filter((y) => !y.ok)) toast(t(x.did === 'add' ? 'admin.users.notAddedIn' : 'admin.users.notRemovedFrom', { shop: x.name, error: x.error ?? '' }), 'bad', 8000);
    },
  };
}

/** Why a tick cannot be changed from here (null: it can). */
const staysBecause = (p: Place) => (!p.may ? 'boutiqueNotMine' : p.in && p.owner ? 'boutiqueOwner' : p.in && p.has.length > 0 ? 'boutiquePaid' : null);

/** `customRole`: the name of the role made in this boutique the person has (it does not exist in the others). */
export function BoutiquesField({ of, customRole }: { of: ReturnType<typeof usePersonBoutiques>; customRole: string | null }) {
  const { t } = useTranslation();
  const title = useId();
  if (!of.on) return null;
  const names = (l: Place[]) => l.map((p) => p.name).join(', ');
  const stays = of.places.flatMap((p) => {
    const why = staysBecause(p);
    return why ? [{ id: p.id, text: t(`admin.users.${why}`, { shop: p.name }) }] : [];
  });
  return (
    // never ui/kit's Field here: it is a <label>, and a tap on its words would tick the first boutique
    <div className="field" role="group" aria-labelledby={title}>
      <span className="lab" id={title}>
        {t('admin.users.boutiques')}
      </span>
      <div className="row" style={{ flexWrap: 'wrap', gap: '8px 16px' }}>
        {of.boutiques.map((b) => {
          const p = of.places.find((x) => x.id === b.id);
          return (
            <label key={b.id} className="row nowrap" style={{ gap: 8 }}>
              <input type="checkbox" checked={b.current || (!!p && of.ticked(p))} disabled={b.current || !p || !!staysBecause(p)} onChange={() => of.flip(b.id)} />
              <BoutiqueLogo name={b.name} logo={b.logo} size={22} />
              {b.name}
            </label>
          );
        })}
      </div>
      {!of.adds.length && !of.removes.length && <span className="hint">{t('admin.users.boutiquesHint')}</span>}
      {stays.map((x) => (
        <span key={x.id} className="hint">
          🔒 {x.text}
        </span>
      ))}
      {of.adds.length > 0 && (
        <div className="okbox small">
          {t('admin.users.boutiqueAdd', { list: names(of.adds) })}
          {customRole && ` ${t('admin.users.boutiqueAddCustom', { role: customRole })}`}
        </div>
      )}
      {of.adds.some((p) => of.needs(p).length > 0) && (
        <div className="px-payplans">
          {of.adds.flatMap((p) =>
            of.needs(p).map((k) => (
              <label key={`${p.id}:${k}`} className="px-payplan">
                <span>
                  <b>
                    {t(`paie.tasks.${k}`)} · {p.name}
                  </b>{' '}
                  <em className="px-payplan-req">{t('paie.board.plans.required')}</em>
                </span>
                <PlanSelect need plans={p.plans.filter((x) => x.task === k)} value={of.planIn(p, k)} onChange={(id) => of.pickPlan(p, k, id)} />
              </label>
            )),
          )}
        </div>
      )}
      {of.removes.length > 0 && <div className="warnbox small">{t('admin.users.boutiqueRemove', { list: names(of.removes) })}</div>}
    </div>
  );
}
