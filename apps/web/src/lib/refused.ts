import type { GroupsRefused } from '@pilotix/shared';
import type { TFunction } from 'i18next';

/** One message for every group with no answer (`askInGroups`): how many parcels, and why. Nothing answered at all: the
 *  reason alone. */
export const refusedText = (t: TFunction, refused: GroupsRefused, answered: number) =>
  refused.map((x) => (answered ? t('depot.labels.groupFail', { n: x.count, msg: x.error }) : x.error)).join(' · ');
