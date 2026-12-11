// Pilotix UI kit — same markup and class names as the original app, so its stylesheet applies unchanged.
import { CONF_TONE, ConfStatus, FOLLOW_TONE, FollowStatus, isSwapSub, SAV_TONE, SavStatus, SUB_SWAP_IN, Tone } from '@pilotix/shared';
import { ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import icons from './icons.json';
import { hrefIsOn } from '../lib/features';

// ---------------------------------------------------------------- icons
const EXTRA: Record<string, string> = {
  // Pilot Content › Results: likes, shares, saves
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  // Marketing: trends, cut, videos
  trend: '<path d="M22 7 13.5 15.5 8.5 10.5 2 17"/><path d="M16 7h6v6"/>',
  trenddown: '<path d="M22 17 13.5 8.5 8.5 13.5 2 7"/><path d="M16 17h6v-6"/>',
  cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12"/>',
  film: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4"/>',
  // SAV: problems and the customer's satisfaction
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  boxminus: '<path d="M21 8v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8"/><path d="M2 4h20v4H2z"/><path d="M9 14h6"/>',
  shirt: '<path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"/>',
  frown: '<circle cx="12" cy="12" r="10"/><path d="M16 16s-1.5-2-4-2-4 2-4 2"/><path d="M9 9h.01M15 9h.01"/>',
  meh: '<circle cx="12" cy="12" r="10"/><path d="M8 15h8"/><path d="M9 9h.01M15 9h.01"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01M15 9h.01"/>',
  laugh: '<circle cx="12" cy="12" r="10"/><path d="M18 13a6 6 0 0 1-6 5 6 6 0 0 1-6-5h12z"/><path d="M9 9h.01M15 9h.01"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  facebook: '<path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/>',
  whatsapp: '<path d="M3 21l1.65-3.8a9 9 0 1 1 3.4 2.9L3 21"/><path d="M9 10a.5.5 0 0 0 1 0V9a.5.5 0 0 0-1 0v1a5 5 0 0 0 5 5h1a.5.5 0 0 0 0-1h-1a.5.5 0 0 0 0 1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  printer: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  userminus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 11h-6"/>',
  userplus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
  chart: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
  ticket: '<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2M13 17v2M13 11v2"/>',
  swap: '<path d="M16 3l4 4-4 4M20 7H4M8 21l-4-4 4-4M4 17h16"/>',
  trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/>',
  filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/>',
  columns: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9M15 21V9"/>',
  chevl: '<path d="m15 18-6-6 6-6"/>',
  chevr: '<path d="m9 18 6-6-6-6"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
  // the Darija book; a customer's voice note
  book: '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
  building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M8 10h.01M16 10h.01M12 10h.01M8 14h.01M16 14h.01M12 14h.01"/>',
  phoneoff: '<path d="M10.7 13.3a16 16 0 0 0 3 2.4l1.3-1.3a2 2 0 0 1 2.1-.4 12.8 12.8 0 0 0 2.8.7A2 2 0 0 1 22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1M5.2 13.3A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.3 1.9.7 2.8a2 2 0 0 1-.4 2.1L8.1 9.9"/><path d="M22 2 2 22"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  comments: '<path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/>',
  reply: '<path d="m9 17-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
  eyeoff: '<path d="M9.9 9.9a3 3 0 1 0 4.2 4.2"/><path d="M10.7 5.1A10.4 10.4 0 0 1 12 5c7 0 10 7 10 7a13.2 13.2 0 0 1-1.7 2.7"/><path d="M6.6 6.6A13.5 13.5 0 0 0 2 12s3 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  play: '<circle cx="12" cy="12" r="10"/><path d="m10 8 6 4-6 4z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
  cart: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2 2h2.5l2.7 12.4a2 2 0 0 0 2 1.6h9.6a2 2 0 0 0 2-1.6L22 7H5.2"/>',
  // Point de vente: « Carte CIB »
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
  minus: '<path d="M5 12h14"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  // Pilotix control room: shops, keys, suspend
  store: '<path d="M3 9 4.5 4h15L21 9"/><path d="M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0Z"/><path d="M5 13v8h14v-8M10 21v-5h4v5"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  pause: '<circle cx="12" cy="12" r="10"/><path d="M10 15V9M14 15V9"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
  // AI Spy: follow a page, the Chrome extension
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  puzzle: '<path d="M19.4 15.4a1 1 0 0 0-.3.9l.5 2.6a2 2 0 0 1-2 2.4h-2.2a1 1 0 0 1-1-1.2 2 2 0 1 0-3.8 0 1 1 0 0 1-1 1.2H7.4a2 2 0 0 1-2-2v-2.2a1 1 0 0 1 1.2-1 2 2 0 1 0 0-3.8 1 1 0 0 1-1.2-1V6.4a2 2 0 0 1 2-2h2.2a1 1 0 0 0 1-1.2 2 2 0 1 1 3.8 0 1 1 0 0 0 1 1.2h2.2a2 2 0 0 1 2 2v2.2a1 1 0 0 0 1.2 1 2 2 0 1 1 0 3.8 1 1 0 0 0-.9.3z"/>',
  // the bell's sound (layout/Bell)
  volume: '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.4 18.4a9 9 0 0 0 0-12.8"/>',
  volumeoff: '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/>',
  smartphone: '<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>',
};
// confirmation agencies working with stores
EXTRA.handshake = '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>';
// the control room: the server's health, the stores' messages
EXTRA.server = '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>';
EXTRA.database = '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3"/>';
EXTRA.signup = '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>';
// Pilot AI › Comptes: « Tester » a linked account
EXTRA.pulse = '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>';
// Pilot AI › « Push en test »: a version for the control room's test chat only
EXTRA.beaker = '<path d="M10 2v7.53a2 2 0 0 1-.21.9L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.07-10.12a2 2 0 0 1-.21-.9V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/>';
// Pilot Automations: what Pilotix does by itself
EXTRA.zap = '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>';
// AI Pilot › Espace créateur: the folder of the user's computer where the videos stay
EXTRA.folder = '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>';
// Pilot Automations › Pilot Checks: the helpers of a case — a door (it blocks), a doctor (it names the case)
EXTRA.door = '<path d="M18 20V6a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v14"/><path d="M2 20h20"/><path d="M14 12v.01"/>';
EXTRA.stethoscope = '<path d="M11 2v2"/><path d="M5 2v2"/><path d="M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1"/><path d="M8 15a6 6 0 0 0 12 0v-3"/><circle cx="20" cy="10" r="2"/>';
// Produits › a product › Photos: the photo that is the product's main picture
EXTRA.star = '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>';
// a picture opened big: closer, back
EXTRA.zoomin = '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>';
EXTRA.zoomout = '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M8 11h6"/>';
// a picture to add (the guide's answers)
EXTRA.imageplus = '<path d="M16 5h6"/><path d="M19 2v6"/><path d="M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/><circle cx="9" cy="9" r="2"/>';
// the backup door (ui/DoorChip, public/sw.js draws the same)
EXTRA.door = '<path d="M13 4h3a2 2 0 0 1 2 2v14"/><path d="M2 20h3"/><path d="M13 20h9"/><path d="M10 12v.01"/><path d="M13 4.562v16.157a1 1 0 0 1-1.242.97L5 20V5.562a2 2 0 0 1 1.515-1.94l4-1A2 2 0 0 1 13 4.561Z"/>';
// a Facebook page's likes (AI Spy: the competitors' pages)
EXTRA.thumbsup = '<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>';
// where a parcel goes (Suivi's cards: « Commune, Wilaya »)
EXTRA.mappin = '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>';
// written outside Pilotix (Messages: a reply sent from Facebook or Instagram)
EXTRA.externallink = '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>';
const ALL = { ...(icons as Record<string, string>), ...EXTRA };
export type IconName = keyof typeof ALL | string;

export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  const body = ALL[name as string] ?? ALL.help;
  return (
    <span className={`bji ${className}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: body }} />
    </span>
  );
}

// ---------------------------------------------------------------- statuses
/** "Ticket SAV-0003": an exchange parcel belongs to a SAV ticket, not to the orders. */
/** A name shown as a chip (agent, delivery partner…). With onRemove, hovering it turns it into a red "Retirer" and a click removes it. */
export function RemovableChip({ name, onRemove, removeLabel, disabled, tone = 'info' }: { name: string | null | undefined; onRemove?: () => void; removeLabel?: string; disabled?: boolean; /** 'mgr': an agent manager's orange chip */ tone?: 'info' | 'mgr' }) {
  const { t } = useTranslation();
  if (!name) return <span className="muted">—</span>;
  if (!onRemove) return <span className={`badge t-${tone} px-rmchip-s`} title={name}>{name}</span>;
  const label = removeLabel ?? t('common.remove');
  return (
    <button type="button" className={`badge t-${tone} px-rmchip`} title={`${name} — ${label}`} aria-label={`${label} : ${name}`} disabled={disabled} onClick={(e) => (e.stopPropagation(), onRemove())}>
      <span className="px-rmchip-n">{name}</span>
      <span className="px-rmchip-x" aria-hidden="true">✕ {t('common.remove')}</span>
    </button>
  );
}

/** An order the store's confirmation agency works on, as the seller sees it: the agency's name, never its agent (owner's
 *  rule, 26 Nov 2026). */
export function AgencyChip({ name }: { name: string }) {
  return (
    <span className="badge t-warn px-agchip" title={name}>
      <Icon name="briefcase" />
      <span className="px-agchip-n">{name}</span>
    </span>
  );
}

export function TicketTag({ savRef }: { savRef: string | null | undefined }) {
  const { t } = useTranslation();
  if (!savRef) return null;
  return <span className="px-ticket ltr">{t('sav.tag', { ref: savRef })}</span>;
}

/** The two orders of a swap: a small « Swap » tag next to their delivery status, everywhere they show (the owner's choice,
 *  25 Nov 2026) — the one that got the parcel (« En livraison »), the one whose customer did not take it (« Annulé »). */
export function SwapTag({ sub }: { sub: string | null | undefined }) {
  const { t } = useTranslation();
  if (!isSwapSub(sub)) return null;
  return (
    <span className="px-swaptag" title={t(sub === SUB_SWAP_IN ? 'orders.swapTag.inT' : 'orders.swapTag.outT')}>
      {t('orders.swapTag.label')}
    </span>
  );
}

/** `sub`: the order's delivery sub-status — a swapped parcel gets its « Swap » tag next to the status. */
export function StatusBadge({ kind, status, sub }: { kind: 'conf' | 'follow' | 'sav'; status: string | null | undefined; sub?: string | null }) {
  const { t } = useTranslation();
  if (!status) return <span className="muted">—</span>;
  const tone: Tone = kind === 'conf' ? CONF_TONE[status as ConfStatus] : kind === 'follow' ? FOLLOW_TONE[status as FollowStatus] : SAV_TONE[status as SavStatus];
  const badge = <span className={`badge t-${tone ?? 'off'}`}>{t(`${kind === 'sav' ? 'sav.status' : kind === 'conf' ? 'status.conf' : 'status.follow'}.${status}`, { defaultValue: status })}</span>;
  if (kind !== 'follow' || !isSwapSub(sub)) return badge;
  return (
    <span className="px-st-swap">
      {badge}
      <SwapTag sub={sub} />
    </span>
  );
}

// ---------------------------------------------------------------- layout blocks
export function Card({ title, help, actions, children, className = '', badge }: { title?: ReactNode; help?: string; actions?: ReactNode; children?: ReactNode; className?: string; badge?: ReactNode }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          <h2>
            {title}
            {badge !== undefined && <> {badge}</>}
            {help && <Help text={help} label={typeof title === 'string' ? title : ''} />}
          </h2>
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** The "?" next to a title that explains a number. */
/** The "?" next to a title or a number: the note opens when the pointer is over it (or on focus / tap), in one bubble
 *  drawn above everything (never cut by a card), placed under the icon and kept inside the screen. */
export function Help({ text, label = '' }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; arrow: number; below: boolean } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const id = useId();
  const hide = useRef<number>();
  const show = () => {
    window.clearTimeout(hide.current);
    setOpen(true);
  };
  const later = () => {
    window.clearTimeout(hide.current);
    hide.current = window.setTimeout(() => setOpen(false), 120);
  };
  useLayoutEffect(() => {
    if (!open || !ref.current || !tip.current) return;
    const r = ref.current.getBoundingClientRect();
    const w = tip.current.offsetWidth;
    const h = tip.current.offsetHeight;
    const vw = window.innerWidth;
    const below = r.bottom + 10 + h < window.innerHeight - 8 || r.top - 10 - h < 8;
    const cx = r.left + r.width / 2;
    const left = Math.min(Math.max(8, cx - w / 2), vw - w - 8);
    setPos({ top: below ? r.bottom + 10 : r.top - 10 - h, left, arrow: cx - left, below });
  }, [open, text]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', () => setOpen(false), { once: true, capture: true });
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <span
      ref={ref}
      className="bjq px-help"
      tabIndex={0}
      role="button"
      aria-label={`? ${label}`}
      aria-expanded={open}
      aria-describedby={open ? id : undefined}
      onMouseEnter={show}
      onMouseLeave={later}
      onFocus={show}
      onBlur={later}
      onClick={(e) => (e.stopPropagation(), setOpen(!open))}
    >
      <svg viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.6-3 4.2" />
        <circle cx="12" cy="18.2" r="0.4" fill="currentColor" />
      </svg>
      {open &&
        createPortal(
          <span
            ref={tip}
            id={id}
            role="tooltip"
            className={`px-tip ${pos?.below === false ? 'above' : ''}`}
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, ['--ax' as string]: `${pos?.arrow ?? 20}px` }}
            onMouseEnter={show}
            onMouseLeave={later}
          >
            {label && <b className="px-tip-t">{label}</b>}
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}

export function Kpis({ children }: { children: ReactNode }) {
  return <div className="kpis">{children}</div>;
}

/** Faint brand icon in the bottom corner of a number box (design C+). */
export function KpiIcon({ name }: { name?: string }) {
  return name ? (
    <span className="kpi-ic" aria-hidden="true">
      <Icon name={name} />
    </span>
  ) : null;
}

/** ▲ / ▼ change against the previous period, as a pill (green when it goes the good way), with what it compares to. */
export function Trend({ v, goodDown, pts, vs }: { v: number | null | undefined; goodDown?: boolean; pts?: boolean; vs?: string }) {
  const { t } = useTranslation();
  if (v === null || v === undefined || !isFinite(v)) return null;
  const up = v > 0;
  const flat = Math.abs(v) < 0.0005;
  const good = flat ? null : up !== !!goodDown;
  const txt = pts ? `${Math.abs(v * 100).toFixed(1).replace('.', ',')} pts` : `${Math.round(Math.abs(v) * 100)} %`;
  return (
    <span className={`kpi-tr ${good === null ? '' : good ? 'good' : 'bad'}`} title={vs ?? t('common.vsPrev')}>
      {flat ? '=' : up ? '▲' : '▼'} {txt}
      {vs && <em>{vs}</em>}
    </span>
  );
}

/** "1 555 850 DA" → the number, then a smaller "DA". */
export function KpiValue({ value }: { value: ReactNode }) {
  if (typeof value === 'string') {
    const m = value.match(/^(.*\d)\s+(DA|د\.ج)$/);
    if (m)
      return (
        <span className="v ltr">
          {m[1]}
          <small>{m[2]}</small>
        </span>
      );
  }
  return <span className="v ltr">{value}</span>;
}

/** The inside of every number box (design C+): title + trend on top, number, rate bar, description, faint icon, "Voir →". */
export function KpiBody({ label, value, sub, help, icon, trend, rate, alert, go }: { label: ReactNode; value: ReactNode; sub?: ReactNode; help?: ReactNode; icon?: string; trend?: ReactNode; rate?: number | null; alert?: boolean; go?: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="kpi-top">
        <span className="l">
          {alert && <i className="kpi-dot" aria-hidden="true" />}
          {label}
          {help}
        </span>
        {trend}
      </span>
      <KpiValue value={value} />
      {rate !== undefined && rate !== null && isFinite(rate) && (
        <span className={`kpi-bar ${rate >= 0.75 ? 'good' : ''}`} aria-hidden="true">
          <i style={{ width: `${Math.max(0, Math.min(1, rate)) * 100}%` }} />
        </span>
      )}
      {sub !== undefined && <span className="s">{sub}</span>}
      <KpiIcon name={icon} />
      {go && <span className="kpi-go">{t('common.see')} →</span>}
    </>
  );
}

export function Kpi({ label, value, sub, tone, onClick, active, big, help, icon, trend, href, rate }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: Tone; onClick?: () => void; active?: boolean; big?: boolean; help?: string; icon?: string; trend?: ReactNode; href?: string; rate?: number | null }) {
  const cls = `kpi${tone ? ` t-${tone}` : ''}${big ? ' big' : ''}${active ? ' on' : ''}${onClick || href ? ' clickable' : ''}`;
  const body = <KpiBody label={label} value={value} sub={sub} help={help ? <Help text={help} /> : null} icon={icon} trend={trend} rate={rate} alert={tone === 'bad'} go={!!(onClick || href)} />;
  if (href)
    return (
      <a className={cls} href={href}>
        {body}
      </a>
    );
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} aria-pressed={active} style={{ textAlign: 'start', font: 'inherit', cursor: 'pointer' }}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode; count?: number }[] }) {
  return (
    <div className="tabs" role="tablist">
      {items.map((it) => (
        <button key={it.value} type="button" role="tab" aria-selected={value === it.value} className={`tab ${value === it.value ? 'on' : ''}`} onClick={() => onChange(it.value)}>
          {it.label}
          {it.count !== undefined && <b className="ltr"> {it.count}</b>}
        </button>
      ))}
    </div>
  );
}

/**
 * The stage bar under the top bar ("Nouvelles › En cours › Confirmées"): a page's tabs. Sub-pages not in the shop's plan
 * are left out. `end`: the page's own settings (« Réglages », a gear), set apart at the end of the bar and kept in view
 * when the bar scrolls (a phone).
 */
export function StageBar({
  items: all,
  current: shown,
  flow = true,
  end,
  chart,
}: {
  items: { key: string; label: string; href: string; count?: number }[];
  current: string;
  flow?: boolean;
  end?: { key: string; label: string; href: string } | null;
  /** « Statistiques » of the tab shown (a chart), pinned with « Réglages » at the end of the bar (the owner, 1 Dec 2026:
   *  « statistique beside paramètre in all of them… all the tab should be there to be pressed ») */
  chart?: { on: boolean; href: string; label: string } | null;
}) {
  const items = all.filter((it) => hrefIsOn(it.href));
  const cfg = end && hrefIsOn(end.href) ? end : null;
  const bar = useRef<HTMLElement>(null);
  // the clicked stage lights up straight away, even while its page is still being built
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [shown]);
  const current = picked ?? shown;
  // a bar wider than the screen (a phone): the current stage is brought into view, not left behind the edge — again once
  // the numbers are in (they widen the stages and pushed it out)
  const nums = items.map((it) => it.count ?? '').join();
  useEffect(() => {
    const b = bar.current;
    const on = b?.querySelector<HTMLElement>('.bjm-p.on');
    if (b && on && b.scrollWidth > b.clientWidth + 1) {
      const r = b.getBoundingClientRect();
      const o = on.getBoundingClientRect();
      if (o.left < r.left + 8 || o.right > r.right - 8) b.scrollBy({ left: o.left + o.width / 2 - (r.left + r.width / 2) });
    }
  }, [current, nums]);
  return (
    <nav ref={bar} className={`bjm-bar ${flow ? 'flow' : ''}`} aria-label="Étapes">
      {items.map((it, i) => (
        <span key={it.key} style={{ display: 'contents' }}>
          {i > 0 && flow && (
            <span className="bjm-ar" aria-hidden="true">
              ›
            </span>
          )}
          <a className={`bjm-p ${current === it.key ? 'on' : ''}`} href={chart?.on ? `${it.href}/stats` : it.href} aria-current={current === it.key ? 'page' : undefined} onClick={() => it.key !== shown && setPicked(it.key)}>
            <span className="bjm-l">{it.label}</span>
            {it.count !== undefined && <b className="bjm-n ltr">{it.count}</b>}
          </a>
        </span>
      ))}
      {(cfg || chart) && (
        <span className="bjm-end">
          {chart && (
            <a className={`bjm-p bjm-ico ${chart.on ? 'on' : ''}`} href={chart.href} aria-label={chart.label} title={chart.label} aria-current={chart.on ? 'page' : undefined}>
              <Icon name="chart" />
            </a>
          )}
          {cfg && (
            <a className={`bjm-p bjm-cfg ${current === cfg.key ? 'on' : ''}`} href={cfg.href} aria-label={cfg.label} title={cfg.label} aria-current={current === cfg.key ? 'page' : undefined} onClick={() => cfg.key !== shown && setPicked(cfg.key)}>
              <Icon name="settings" />
              <span className="bjm-l">{cfg.label}</span>
            </a>
          )}
        </span>
      )}
    </nav>
  );
}

export function Loading() {
  const { t } = useTranslation();
  return <div className="loading">{t('common.loading')}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty-box">{children}</div>;
}

export function ErrorBox({ error, onRetry }: { error?: Error | null; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="empty-box">
      <p>{error?.message || t('common.error')}</p>
      {onRetry && (
        <button className="btn small" onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </div>
  );
}

export function Field({ label, hint, children, wide }: { label: ReactNode; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <label className="field" style={wide ? { gridColumn: '1 / -1' } : undefined}>
      <span className="lab">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Pager({ page, pageSize, total, onPage, onSize, sizes = [20, 50, 100] }: { page: number; pageSize: number; total: number; onPage: (p: number) => void; onSize?: (s: number) => void; sizes?: number[] }) {
  const { t } = useTranslation();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const id = useId();
  return (
    <div className="pager">
      <span className="muted">
        {t('common.total')} <span className="ltr">{total}</span>
      </span>
      <button className="btn small" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={t('common.prev')}>
        ‹
      </button>
      <span className="ltr">
        {page} / {pages}
      </span>
      <button className="btn small" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label={t('common.next')}>
        ›
      </button>
      {onSize && (
        <select aria-label={t('common.perPage')} className="qsz" value={pageSize} onChange={(e) => onSize(Number(e.target.value))}>
          {sizes.map((s) => (
            <option key={s} value={s}>
              {s} / {t('common.page')}
            </option>
          ))}
        </select>
      )}
      <label className="row nowrap qgol" htmlFor={id}>
        <span className="muted small">{t('common.goTo')}</span>
        <input id={id} type="number" min={1} max={pages} value={page} className="qgo" onChange={(e) => onPage(Math.min(pages, Math.max(1, Number(e.target.value) || 1)))} />
      </label>
    </div>
  );
}

/** Sortable column header with the ↕ ▲ ▼ arrows of the original app. */
export function SortTh<K extends string>({ k, sort, dir, onSort, children, num, extra, after }: { k: K; sort: K; dir: 'asc' | 'desc'; onSort: (k: K) => void; children: ReactNode; num?: boolean; extra?: React.ThHTMLAttributes<HTMLTableCellElement> & Record<string, unknown>; after?: ReactNode }) {
  const on = sort === k;
  return (
    <th {...extra} className={`${num ? 'num ' : ''}qsort ${(extra?.className as string) ?? ''}`} aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="qsort-btn" onClick={() => onSort(k)}>
        {children}
        <span className="qarr" data-dir={on ? dir : 'none'} aria-hidden="true">
          {on ? (dir === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
      {after}
    </th>
  );
}

/** Sticky navy bar shown when rows are selected. */
export function BulkBar({ count, children, onClear }: { count: number; children: ReactNode; onClear: () => void }) {
  const { t } = useTranslation();
  if (!count) return null;
  return (
    <div className="bulkbar" role="toolbar">
      <b>{t('common.selected', { count })}</b>
      {children}
      <button className="btn small ghost" onClick={onClear} style={{ color: 'inherit' }}>
        {t('common.unselect')}
      </button>
    </div>
  );
}

/** Period picker shared by stats cards. */
export function PeriodSelect({ value, onChange, options = ['today', 'yesterday', '7d', '30d', 'month', 'lastmonth'] }: { value: string; onChange: (v: string) => void; options?: string[] }) {
  const { t } = useTranslation();
  return (
    <select className="bjkf-sel" aria-label={t('common.period')} value={value} onChange={(e) => onChange(e.target.value)} style={{ width: 'auto' }}>
      {options.map((o) => (
        <option key={o} value={o}>
          {t(`common.periods.${o}`)}
        </option>
      ))}
    </select>
  );
}

/** Copy to clipboard with a fallback (some app views refuse the clipboard). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand?.('copy') ?? false;
    ta.remove();
    return ok;
  }
}
