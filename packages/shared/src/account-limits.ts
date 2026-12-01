// The limits of what a person types to sign up, log in and make a store. Checked by the server (`core/platform/signup.ts
// › SignupInput`, `AddStoreInput`; `server/api.ts › LoginBody`, `PhoneBody`, `ForgotBody`, `ResetBody`, the phone check
// and the sign-up code) and applied by the web forms (`web/layout/Accounts.tsx`). One place: change them here only.

export const ACCOUNT_LIMITS = {
  /** the person's full name (sign-up): at least 2 letters */
  nameMin: 2,
  nameMax: 80,
  /** an e-mail address (sign-up, login, forgotten password) */
  emailMax: 200,
  /** a password: at least 8 characters (`passwordProblem`), at most 200 */
  passwordMin: 8,
  passwordMax: 200,
  /** a phone number as typed (spaces, +213…) */
  phoneMax: 30,
  /** the name of a store, an agency or a marketer's space: at least 2 letters when one is made */
  storeNameMin: 2,
  storeNameMax: 80,
  /** the store's web address (« pilotix.app/<slug> ») */
  slugMax: 40,
  /** the WhatsApp code Pilotix sends: this many digits */
  phoneCodeDigits: 6,
} as const;
