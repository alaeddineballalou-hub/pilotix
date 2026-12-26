// « ↶ Annuler » right after a status change: the message at the bottom of the screen carries the button (8 s); the
// person's own change of these orders goes back (orders.undo / orders.undoMany, the rules on the server).
import { askInGroups, REQUEST_LIMITS } from '@pilotix/shared';
import { rpc } from './backend';
import i18n from './i18n';
import { toast } from '../ui/toast';

export function toastUndo(text: string, ids: number[], refresh: () => void, tone: 'ok' | 'bad' | 'info' = 'ok') {
  if (!ids.length) return toast(text, tone);
  toast(text, tone, 8000, {
    label: `↶ ${i18n.t('orders.undo.do')}`,
    run: async () => {
      try {
        if (ids.length === 1) await rpc('orders.undo', { id: ids[0] });
        else {
          // (over the limit of one request: group after group, one answer for all)
          const { answers, refused } = await askInGroups(ids, REQUEST_LIMITS.undo, (group) => rpc('orders.undoMany', { ids: group }));
          if (!answers.length) throw new Error(refused[0].error);
          const done = answers.reduce((n, r) => n + r.done.length, 0);
          const why = answers.flatMap((r) => r.refused)[0]?.why ?? refused[0]?.error;
          if (why !== undefined) {
            toast(i18n.t('orders.undo.some', { done, count: ids.length, why }), done ? 'info' : 'bad', 6000);
            refresh();
            return;
          }
        }
        toast(i18n.t('orders.undo.done'), 'ok');
      } catch (e: any) {
        toast(e?.message ?? String(e), 'bad', 6000);
      }
      refresh();
    },
  });
}
