/** A new status (or another call attempt) takes priority over saving edits alone. */
export function orderSaveAction(status: string, pending: string | undefined, editable: boolean, dirty: boolean) {
  if (pending && (pending === 'try' || pending !== status)) return 'status';
  if (status === 'confirmed' && editable && dirty) return 'edits';
  return null;
}
