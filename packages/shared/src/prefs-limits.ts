// The ranges of the numbers in Livraison › Préférences (`web/pages/livraison/Preferences.tsx`): the backup company's
// wait, the « sans stock » ring, Suivi's stuck days, call tries and alert clock. Checked by the server
// (`core/modules/prefs.ts › prefsIn`, `prefs.set`) and applied by the page's boxes and clamps. One place: change them
// here only.

export const PREFS_LIMITS = {
  /** « Livraison privée » waiting orders go to the backup company after … hours (`privateBackup.hours`) */
  backupHoursMin: 1,
  backupHoursMax: 240,
  /** a « sans stock » order rings after … days (`noStockDays`) */
  noStockDaysMin: 1,
  noStockDaysMax: 30,
  /** Suivi: a parcel is stuck after … days (`suiviStuck.days`) */
  stuckDaysMin: 1,
  stuckDaysMax: 30,
  /** Suivi: calls tried before giving up (`suiviTries.calls`) */
  triesCallsMin: 1,
  triesCallsMax: 10,
  /** Suivi: minutes between two calls (`suiviTries.gapMinutes`) */
  triesGapMinutesMin: 0,
  triesGapMinutesMax: 1440,
  /** Suivi alert clock: first look after … hours (`suiviClock.firstHours`, not whole: 0.25 = 15 min) */
  clockFirstHoursMin: 0.25,
  clockFirstHoursMax: 48,
  /** Suivi alert clock: solved within … hours (`suiviClock.solveHours`) */
  clockSolveHoursMin: 1,
  clockSolveHoursMax: 168,
} as const;
