# Critical screens before any deeper change (P0-09)

Taken 2 Dec 2026 from the demo build of `main` at `227197f` (branch `artifact-build`), with `scripts/baseline-screens.cjs`
(how to run it: the comment at its top). Demo shop only: no real customer, phone or order. Computer 1440×900, phone
390×844, French, Algiers time. A later change to one of these screens takes the same picture again and compares.

| Picture | Who (demo account) | What it shows, as it works today |
|---|---|---|
| `accueil-vendeur.png` | Sofiane, seller | Home: the shop's numbers and what needs him |
| `accueil-manager-yacine.png` | Yacine, agent manager | Home of a manager: his team |
| `commandes-tout-admin.png` | Administrator | Commandes › Tous: every order, filters, columns |
| `confirmation-attente-samira.png` (+ `-phone`) | Samira, confirmation | « Appels en retard » banner with « Appeler » the next order; tabs Nouvelles › En cours › Confirmées; « À rappeler / Plus tard / Reportées »; rows with chrono, attempts (n/3), client score |
| `suivi-alertes-nadia.png` (+ `-phone`) | Nadia, suivi | Nouvelles alertes: En retard / À appeler vite / À temps; cards with the parcel's tracking and the customer's number first (locked rule), « Jamais appelé », the problem in red, « Corriger la commune » |
| `depot-preparer-karim.png` (+ `-phone`) | Karim, dépôt | En préparation › À préparer: one card per product and variant with « à prendre » and the stock; tabs En dispatch, Dispatchées, Retours / Échanges, Erreurs de livraison, Réclamation |
| `depot-dispatchees-karim.png` | Karim | Dispatchées: parcels handed to the companies |
| `depot-retours-karim.png` | Karim | Retours / Échanges |
| `dashboard-karim.png` | Karim | Agent dashboard: Mon Co-Pilot score, « Maintenant » (À appeler, Sans stock, À préparer, En livraison), « Mes erreurs » with « Pas moi » |
| `produits-admin.png` | Administrator | Produits & stock |
| `livraison-admin.png` | Administrator | Livraison › companies and their APIs |
| `caisse-admin.png` | Administrator | Caisse |
| `sav-tickets-manager.png` | Yacine | SAV › Tickets |

Not pictured (no demo screen): the Android app (Phase 4, P4-05), the Chrome extensions on ZR and Facebook pages.
