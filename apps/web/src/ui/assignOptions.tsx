// « Assigner un agent »'s choices, the same in Confirmation and in Suivi, on a computer and on a phone (the owner's
// design 3, 30 Nov 2026): « Votre agence » with its briefcase and « Elle choisit son agent », then « Votre équipe » with
// each person's initials. ui/SelectPicker draws them from the options' data-ic / data-av / data-sub. An agency's value is
// « a<id> », a person's his id.
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';

export interface AssignTo {
  /** the seller's agency doing this work (one line: the agency, never one of its agents) */
  agencies: { id: number; name: string }[];
  /** the giver's own people */
  agents: { id: number; name: string }[];
  /** the chefs d'équipe the orders go to first (« Assigner un manager », the owner, 9 Dec 2026): the phone's bar puts
   *  them first, under « Agents managers » */
  managers?: { id: number; name: string }[];
}

/** A choice of the phone's bar: `group` puts it under a title, `ic` / `av` / `sub` draw an icon or initials and a small line. */
export type PickOption = { value: string; label: string; group?: string; ic?: string; av?: string; sub?: string };

/** A person's initials: the first letter of the first two words — « Ali Mansouri » → « AM », « Riad (Suivi) » → « R »,
 *  « Moh-streameur » → « M ». */
export const initialsOf = (name: string) =>
  name
    .replace(/\(.*?\)/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => Array.from(w).find((c) => /\p{L}/u.test(c)) ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

/** The <option>s of a <select>: the agency's group, then the team's (no titles when there is no agency). `peopleGroup`:
 *  the people's title under the agency (« Agents managers » in « Assigner un manager »). */
export function AssignOptions({ to, peopleGroup }: { to: AssignTo; peopleGroup?: string }) {
  const { t } = useTranslation();
  const people = to.agents.map((a) => (
    <option key={a.id} value={a.id} data-av={initialsOf(a.name)}>
      {a.name}
    </option>
  ));
  if (!to.agencies.length) return <>{people}</>;
  return (
    <>
      <optgroup label={t('confirmation.tb.agencyGroup')}>
        {to.agencies.map((a) => (
          <option key={`a${a.id}`} value={`a${a.id}`} data-ic="briefcase" data-sub={t('confirmation.tb.agencyHint')}>
            {a.name}
          </option>
        ))}
      </optgroup>
      <optgroup label={peopleGroup ?? t('confirmation.tb.teamGroup')}>{people}</optgroup>
    </>
  );
}

/** The same choices for the phone's bar (confirmation/PhoneList › PickBar). */
export function assignPicks(t: (k: string) => string, to: AssignTo): PickOption[] {
  const managers = to.managers ?? [];
  return [
    ...to.agencies.map((a) => ({ value: `a${a.id}`, label: a.name, group: t('confirmation.tb.agencyGroup'), ic: 'briefcase', sub: t('confirmation.tb.agencyHint') })),
    // (`m…`: into the manager's box, never as the agent — the owner, 10 Dec 2026)
    ...managers.map((a) => ({ value: `m${a.id}`, label: a.name, group: t('confirmation.tb.managerGroup'), av: initialsOf(a.name) })),
    ...to.agents.filter((a) => !managers.some((m) => m.id === a.id)).map((a) => ({ value: String(a.id), label: a.name, group: to.agencies.length || managers.length ? t('confirmation.tb.teamGroup') : undefined, av: initialsOf(a.name) })),
  ];
}

/** Those choices as <option>s (the phone's bar, the red box over En cours): the ones of a same title together. */
export function PickList({ options }: { options: PickOption[] }) {
  const groups: { title?: string; items: PickOption[] }[] = [];
  for (const o of options) {
    const last = groups[groups.length - 1];
    if (last && last.title === o.group) last.items.push(o);
    else groups.push({ title: o.group, items: [o] });
  }
  return (
    <>
      {groups.map((g, gi) => {
        const opts = g.items.map((o) => (
          <option key={o.value} value={o.value} data-ic={o.ic} data-av={o.av} data-sub={o.sub}>
            {o.label}
          </option>
        ));
        return g.title ? (
          <optgroup key={`g${gi}`} label={g.title}>
            {opts}
          </optgroup>
        ) : (
          <Fragment key={`g${gi}`}>{opts}</Fragment>
        );
      })}
    </>
  );
}
