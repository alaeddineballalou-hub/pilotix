# Changing the keys: every secret, where it lives, how to replace it

> Ledger R-11 (22 Dec 2026). `packages/core/src/test/secretsroutine.test.ts` refuses a new secret without its line here.
> This page holds **names only, never a value** (the repository is public). No agent reads or changes a live key: the
> owner does it, or a person he chooses.

- Last check of the keys: 2026-12-22 (this page written; no live key was changed)
- Next check of the keys: 2027-06-22

The weekly checkpoint (RUNNER.md §8) reminds the owner from that date on. After a check, both dates move: the next one is
6 months later at most.

## When to change a key

- **At once**: it was seen by someone who should not have it (a screenshot, a chat, a log, a lost computer), or a person
  who could read it left.
- **At the 6-month check**: the keys that can be changed with no cut (marked « no cut »). The others only when they leaked.
- **`DATA_KEY` only as §1.5 says**, with the old key beside it: changed alone, the saved keys can no longer be read.

Three rules, whatever the key:

1. **The new one first, the old one deleted last.** Where the provider allows two keys, make the second, give it to
   Pilotix, check, and only then delete the old one. If the key **leaked**, the old one is deleted the same hour.
2. **A change that restarts the server is done at night**, like a deploy (the agents work all day). A leak does not wait.
3. **Never paste a key in a chat, an issue or a commit.** It is typed on the server or in the page that keeps it.

## 1. On the server (`/opt/pilotix/deploy/.env`)

Who can read this file: whoever opens the server as `root` (the owner's SSH key or password, the Contabo console). It is
not in the database, nor in git.

| Secret | What it opens; if it leaks | How to replace it | Cut |
|---|---|---|---|
| `JWT_SECRET` | Signs every login: a shop, the control room, the store picker, the backup door, the AI assistants' links. With it, anyone makes themselves a login of any shop **and of the control room** | §1.1 | Everyone logs in again (browser, phone app, control room; « remember this device » too) and **each AI assistant is linked again** in Mon profil. Server restarted. **A planned change (no leak): nobody logs in again**, two keys during 8 days, §1.1 |
| `JWT_SECRET_OLD` (with `JWT_SECRET_OLD_UNTIL`, its end) | Only during a planned change of `JWT_SECRET`: the key before it, which still **reads** the logins it signed. As dangerous as `JWT_SECRET` until its end | §1.1: both lines taken away after the end | No cut |
| `DATA_KEY` | Seals the secrets saved in the database (§3, §4). Alone it opens nothing; with a copy of the database it shows them all | §1.5, never alone. If it leaked **with** a copy of the database, changing it is not enough: replace each key of §3 and §4 at its provider: that is what makes those useless (not the pepper, which cannot be replaced) | No cut: two keys during the change; the server restarts twice |
| `DATA_KEY_OLD` | Only during a change of `DATA_KEY`: the key before it, which still **opens** what it sealed (it never seals). As dangerous as `DATA_KEY` | §1.5: the line taken away once the Doctor says so | No cut |
| `POSTGRES_PASSWORD` | The database. It is not reachable from the internet (only Docker's own network): useful only to someone already on the server | §1.2 | Database and server restarted |
| `SMTP_PASS` (with `SMTP_USER`) | Sends e-mails as Pilotix (Brevo): false e-mails to the shops, the quota used up | §1.3 | No cut: two keys at Brevo; the server restarts |
| `FIREBASE_SERVICE_ACCOUNT_B64` | Sends notifications to the phone app; reads the Play Integrity proofs | Never by hand here: it comes from GitHub (§2) | No cut |
| `BACKUP_B2_KEY_ID`, `BACKUP_B2_KEY` (bucket: `BACKUP_B2_BUCKET`) | Reads and deletes the off-site copies. They are encrypted: unreadable without the passphrase, but they can be **deleted** | §1.4 | No cut: two keys at Backblaze |
| `BACKUP_PASSPHRASE` | Reads the off-site copies (all the shops' data, and `DATA_KEY`) | §1.4 | No cut, but **keep the old one** as long as a copy made with it exists |

Before any change, on the server as root:

```bash
cd /opt/pilotix && install -m 600 deploy/.env "/root/pilotix-env.before-keys-$(date +%F-%H%M)"
```

That copy (in `/root`, never in the code's folder: the boxes are built from it) is the way back (**not for `DATA_KEY`**: §1.5, « Back »): put it in place again
as `deploy/.env`, then `docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --no-build`.
Delete it once the change is checked (it holds the old keys). « Restart » below is that same `docker compose … up -d --no-build`.

### 1.1 `JWT_SECRET`

**It leaked, or may have: this way, and no other.** Everyone logs in again; whoever took the key is out at once.

```bash
sed -i '/^JWT_SECRET_OLD/d' deploy/.env
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" deploy/.env
```

Restart. Check: Pilotix asks for the password; it opens; the control room too. Tell the shops the evening before.
Back: the copy of `deploy/.env` in place, restart: the logins made before work again (those not yet expired).

**A planned change (nobody has the key): nobody logs in again.** The old key only reads, for 8 days; the new one signs.

```bash
if grep -q '^JWT_SECRET_OLD=.' deploy/.env; then echo "NOT CHANGED: JWT_SECRET_OLD is still there (a change going on, or an old one: past its date, take both lines away first)"; else
  OLD=$(sed -n 's/^JWT_SECRET=//p' deploy/.env); sed -i '/^JWT_SECRET_OLD/d' deploy/.env
  printf '\nJWT_SECRET_OLD=%s\nJWT_SECRET_OLD_UNTIL=%s\n' "$OLD" "$(date -u -d '+8 days' +%FT%TZ)" >> deploy/.env
  sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" deploy/.env; unset OLD; echo "CHANGED: restart now"
fi
```

Restart. Check: Pilotix opens without asking the password, and the server's log says « JWT_SECRET_OLD still reads the
logins made before the change, until … » (« is not used » instead: it says why, and everyone logs in again).

- 8 days: the phone app moves to the new key at its first use an hour or more after its last login, and lives 7 days at
  most. A browser lives 12 h. An AI assistant moves the first time it renews its key (every hour when it is used).
- After the date the old key opens nothing, by itself. Then take the two lines away and restart whenever convenient:
  `sed -i '/^JWT_SECRET_OLD/d' deploy/.env`. The Doctor's list of errors gets a warning at each restart until then.
- Still to do again after the date: « remember this device » in the control room (the code is asked once), an AI assistant
  not used during the 8 days (linked again), and an assistant linked before the change that someone wants to link anew
  (take the connector out of the assistant, then add it again).
- A date more than 14 days away, the same key, a short one or an example: the server does not use it and says so when it
  starts. Correct the lines at once: a date too far is looked at again at each start, and is taken once 14 days or less remain.
- Going back to a version of Pilotix older than R-11a (22 Dec 2026): it does not know the old key. During the 8 days the
  logins not yet moved end; and even later, an assistant linked before the change is refused until the newer version is back
  (no link is cut in the database).
- The key leaks during the 8 days: the first way at once (it takes the two lines away).

### 1.2 `POSTGRES_PASSWORD`

PostgreSQL reads this line **only the first time it starts** (an empty disk): changed there alone, the server could no
longer open the database. So PostgreSQL first, then the file. Letters and digits only (it is part of an address).

```bash
NEW=$(openssl rand -hex 32)
if echo "ALTER USER pilotix PASSWORD '$NEW';" | docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec -T postgres psql -v ON_ERROR_STOP=1 -U pilotix -d pilotix; then
  sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$NEW/" deploy/.env && echo "CHANGED: restart now"
else echo "NOT CHANGED: do not restart, nothing to undo"; fi; unset NEW
```

Neither line shown: PostgreSQL may have the new password and the file the old one; run the block again before any
restart. After « CHANGED », restart **at once** (the running server can no longer open new connections). Back: the same with the old password.

### 1.3 `SMTP_PASS` (Brevo)

1. Brevo → Settings → SMTP & API → SMTP: make a **second** SMTP key.
2. `sudo bash /opt/pilotix/deploy/set-email.sh`: it asks for the new key, restarts the server and checks the login
   (« E-mail: OK »).
3. Ask for a « Mot de passe oublié » e-mail; once it arrives, delete the old key at Brevo, and the
   `deploy/.env.before-email-…` file.

### 1.4 The backups (Backblaze)

They can be set in **two places**: `deploy/.env` (the night copy of `backup.sh` and the change log of `wal-ship.sh`) and
the control room › Sauvegardes › « Copie hors du serveur » (`backup_offsite`, §3). Change both when both are filled.

1. Backblaze → Application Keys: a **second** key for this bucket only. Put it in the two lines (or the page). No restart:
   the scripts read the file each time.
2. `sudo bash /opt/pilotix/deploy/backup.sh` must say « Off-site copy: OK » (or « Tester » on the page).
3. Delete the old key at Backblaze.

A new passphrase (16 characters or more) is for the **next** copies; the older ones open only with the old one. Until
the next night's full copy, a restore to a chosen minute needs **both** (the last full copy with the old one, the change log
written since with the new one). Keep both away from the server, with their dates. If it leaked: also delete
the old copies in the bucket once two nights of new ones are there.

### 1.5 `DATA_KEY`

The new key seals; both open; the server seals again with the new one, by itself, everything the old one sealed (R-11b).

```bash
OLD=$(sed -n 's/^DATA_KEY=//p' deploy/.env)
if grep -q '^DATA_KEY_OLD=.' deploy/.env; then echo "NOT CHANGED: DATA_KEY_OLD is still there (a change going on: finish it first)"
elif [ -z "$OLD" ]; then echo "NOT CHANGED: no DATA_KEY in deploy/.env"
else
  sed -i '/^DATA_KEY_OLD/d' deploy/.env; printf '\nDATA_KEY_OLD=%s\n' "$OLD" >> deploy/.env
  sed -i "s|^DATA_KEY=.*|DATA_KEY=$(openssl rand -base64 32)|" deploy/.env; echo "CHANGED: restart now"
fi; unset OLD
```

1. Restart. A minute later, control room › Doctor: « DATA_KEY est changée » = every saved key is sealed with the new one.
   « Le changement de DATA_KEY n'est pas fini » = leave both lines; it looks again every 10 minutes. In red: the old key's
   line is wrong, or it is not the right key: correct it and restart (nothing was overwritten). Only one or two « Illisible »
   while the couriers work: those were already broken before the change. The line names the place (`shop_3 delivery_companies 5` = shop 3, its courier
   number 5; `public` = the first shop): type that key again on its page (§3, §4), and the red goes at the next look. No page for
   it (the pepper): the old key does not open it either, so step 4 may be done once that is the only line left.
2. **Wait for the next night copy** (03:15, then the off-site one within 30 minutes): it is the first one sealed with the new
   key alone. E-mails waiting to leave (about an hour at most) are then gone too.
3. **Keep the old key for the older copies**: those made before the change open only with it (14 days on the server, longer at
   Backblaze). Until step 4, `pilotix-keys.enc` in the bucket holds both keys: download it that morning, and keep it with the
   passphrase, with its date. If the old key leaked, delete the older copies instead, once two nights of new ones are there.
4. The Doctor still says « DATA_KEY est changée »: `sed -i '/^DATA_KEY_OLD/d' deploy/.env`, restart. Never while it says « pas fini »
   (but for the « Illisible » lines with no page, step 1).

**Back** (any time; after step 4, first put the kept key back: a line `DATA_KEY_OLD=<the old key>` in `deploy/.env`): never the old `deploy/.env` alone, the keys are already sealed
with the new one. The two keys the other way round, then the same steps:

```bash
NEW=$(sed -n 's/^DATA_KEY=//p' deploy/.env); OLD=$(sed -n 's/^DATA_KEY_OLD=//p' deploy/.env)
if [ -z "$NEW" ] || [ -z "$OLD" ]; then echo "NOT CHANGED: both lines are needed"
else sed -i -e "s|^DATA_KEY=.*|DATA_KEY=$OLD|" -e "s|^DATA_KEY_OLD=.*|DATA_KEY_OLD=$NEW|" deploy/.env; echo "SWAPPED: restart now"; fi; unset NEW OLD
```

- Going back to a version of Pilotix older than R-11b (22 Dec 2026): it knows only `DATA_KEY`. Safe once the Doctor said « est
  changée »; before that, the keys not yet sealed again cannot be read until the newer version is back (none is lost).
- Going back to a version older than R-11d (22 Dec 2026): notifications still work, but that version does not move `push_keys` to
  a new `DATA_KEY`: do not change `DATA_KEY` there, and keep `DATA_KEY_OLD` if a change is going on.
- The copies of shops kept aside when they moved to the shared tables (schemas `moved_shop_<number>`, if any are still there: no
  screen reads them) are neither sealed nor sealed again: what was
  sealed there opens only with the old key, like an older copy; what was saved readable (the notifications key) stays readable. To see them: `\dn moved_shop*` in `psql`.
- A restore of an older copy: put both lines in the new `deploy/.env` (the key of that copy's date as `DATA_KEY_OLD`).

## 2. In GitHub (Settings › Secrets and variables › Actions)

Who can read them: nobody (GitHub never shows a secret again), but **whoever can push a workflow can use them**: the
owner's GitHub account is the real key. Two-step login on it, and no unknown collaborator.

| Secret | What it opens; if it leaks | How to replace it | Cut |
|---|---|---|---|
| `DEPLOY_SSH_KEY` | On the server: runs `deploy/update.sh` and nothing else (puts a version **of `main`** live, or changes the Firebase key). **And it is the phone app's signing key** while `ANDROID_TEST_KEYSTORE_BASE64` is empty: who has it can sign a false app that installs over the real one | §2.1 | No cut of the site. **It changes the phone app's signing key** unless today's is saved first: read §2.1 |
| `DEPLOY_HOST` | The server's address, not a key | Only when the server changes | — |
| `DEPLOY_KNOWN_HOSTS` | The server's public SSH key: proves GitHub talks to the right server | Only when the server changes: the « Host key: » line of an update | — |
| `FIREBASE_SERVICE_ACCOUNT` | The phone app's notifications (see §1) | Google Cloud → the service account → Keys: a second key (JSON), pasted in this secret; the next deploy sends it to the server; the test notification arrives; then the old key deleted | No cut: two keys at Google |
| `ANDROID_TEST_KEYSTORE_BASE64` | Signs the phone app: with it, someone makes a false app that installs over the real one | Only if it leaked: §2.1, « A new app key » | Every phone removes the app and installs it again by hand |
| `GITHUB_TOKEN` | Made by GitHub for each run, ends with it | Nothing to do | — |

### 2.1 `DEPLOY_SSH_KEY`

While `ANDROID_TEST_KEYSTORE_BASE64` is empty, the phone app's signing key is **made from this key** by a public script
(`mobile/scripts/app-key.mjs`): a new deploy key = a new app key. And `mobile.yml` publishes only an app signed with **today's**
key (its certificate is `APP_CERT`, at the top of that file; then the new app must install over the published one).

- **Planned change** (nothing leaked): « Today's app key saved on its own » first, then the steps below. No
  phone is touched. Without it, the site's deploys work but no new phone app can be published any more.
- **It leaked**: the app's signing key leaked with it. Do the steps below at once (they protect the server), and **do not** save
  today's app key: the false-app risk would stay. The published app keeps the leaked key until « A new app key » is done.

**Today's app key saved on its own** (R-11c). Once, before a planned change, never after a leak. On the server as root,
**before** step 1 below (step 1 already done: write `K=/root/.ssh/pilotix_github_deploy.old` instead):

```bash
(
set -euo pipefail; umask 077
cd /opt/pilotix
K=/root/.ssh/pilotix_github_deploy
D=$(mktemp -d /dev/shm/pilotix-appkey.XXXXXX); trap 'rm -rf "$D"' EXIT
docker run --rm -i --network none -v "$PWD/mobile/scripts:/app:ro" -v "$D:/out" node:22-alpine sh -c 'SEED=$(cat) node /app/app-key.mjs /out' < "$K"
openssl pkcs12 -export -inkey "$D/key.pem" -in "$D/cert.pem" -name androiddebugkey -passout pass:android -out "$D/keystore"
base64 -w0 "$D/keystore" > "$D/text"
WANT=$(grep -oE '\b[0-9a-f]{64}\b' .github/workflows/mobile.yml | head -1)
GOT=$(base64 -d "$D/text" | openssl pkcs12 -passin pass:android -nokeys | openssl x509 -outform DER | sha256sum | cut -d' ' -f1)
if [ -n "$WANT" ] && [ "$GOT" = "$WANT" ]; then
  echo "SAME KEY AS THE PUBLISHED APP. Copy the whole line below into the GitHub secret:"; echo; cat "$D/text"; echo; echo
else echo "NOT THE APP'S KEY: nothing to paste, change nothing"; exit 1; fi
)
```

1. It works in memory, sends the key nowhere, and shows the text only when its certificate is the one `mobile.yml` accepts
   (the published app's). « NOT THE APP'S KEY » = the key in GitHub is not this file: do not change `DEPLOY_SSH_KEY`.
2. GitHub › Settings › Secrets and variables › Actions › New repository secret, name `ANDROID_TEST_KEYSTORE_BASE64`, that
   line. **Keep a copy of that line** with the backups' passphrase, away from the server: GitHub never shows a secret again, and
   once the deploy key has changed it cannot be made again. Then `clear`, and close the window: that line signs the app.
3. The proof, before `DEPLOY_SSH_KEY` is touched: Actions › « Pilotix app » › Run workflow, on **a branch that is not
   `main`** (on `main` it publishes to the phones). Its log must say « app key: from ANDROID_TEST_KEYSTORE_BASE64 » and
   « the app is signed by the certificate » followed by the certificate written in `mobile.yml`. Anything else: delete
   the secret, all is as before.

From then on the app no longer depends on `DEPLOY_SSH_KEY`. Back: delete the secret (only while `DEPLOY_SSH_KEY` is still
the old one).

**A new app key** (R-11f). Only after a leak of `DEPLOY_SSH_KEY` or of the keystore. Android refuses to put an app signed by another
key over the one on a phone, so **every phone removes the old app and installs the new one by hand, once**.

1. `DEPLOY_SSH_KEY` first: the steps below (« On the server as root »), 1 to 3. Also when only the keystore leaked: while it is
   today's app key it was made from this key. Then **delete** the secret `ANDROID_TEST_KEYSTORE_BASE64` if it exists: GitHub makes the new
   app key from the new deploy key, nobody handles it.
2. The new certificate: Actions › « Pilotix app » › Run workflow, on **a branch that is not `main`**. Its log says « app key: made
   from DEPLOY_SSH_KEY », then « the app is signed by the certificate … ». It must **not** be the one in `mobile.yml`
   (`APP_CERT`): the same = still the leaked key, go back to 1.
3. The live site must already know this way (R-11f): its live commit (Doctor) comes after the one that
   brought `APP_KEY_AFTER` to `main`. An older site would offer the one-tap update to every phone. Then the version published today: `"build"` in
   <https://github.com/alaeddineballalou-hub/pilotix/releases/download/app-test/app-version.json>.
4. On a branch, in `.github/workflows/mobile.yml`, two lines and nothing else: `APP_CERT` = the certificate of 2, `APP_KEY_AFTER` =
   the version of 3.
5. If `PLAY_INTEGRITY_CERTS` is set in `deploy/.env`: the certificate in its other writing (same log, « the same for
   PLAY_INTEGRITY_CERTS ») added after a comma, then the server restarted. The old one is taken out once the phones have moved.
6. **The owner's yes**, then that change on `main`: the push **runs « Pilotix app » and publishes to the phones by itself**. The test
   « install over the published app » is left out that once: only while the published version is exactly `APP_KEY_AFTER`. Another app
   published in between stops it and says which number to write. From the next app on, the test
   runs again. Both lines then stay as they are: another number is refused.
7. The phones: those on the old key see « Nouvelle app Pilotix à installer » (never the update in one tap, which Android would
   refuse). The team is told: send what is waiting, remove the old app, install the new one **only from Pilotix's own download
   page**, log in again. **Only once the team says it has sent what was waiting**: control room › Réglages › App Android ›
   « Rendre … obligatoire » (it closes the old app's screens at once).

A false app signed with the leaked key can still replace an **old** app: the danger ends on a phone when it has the new one.
There is no way back to the leaked key.

On the server as root:

1. The old key set aside (both names matter: step 3 reads the second), and a new one made and added. Both are accepted.
   Run it **once** (a second time would set the new key aside as « old »):

```bash
mv /root/.ssh/pilotix_github_deploy /root/.ssh/pilotix_github_deploy.old
mv /root/.ssh/pilotix_github_deploy.pub /root/.ssh/pilotix_github_deploy.old.pub
bash /opt/pilotix/deploy/setup-github-deploy.sh
```

2. Paste the new one in the GitHub secret. The next « Deploy » proves it.
3. Then the old key's line goes (the script never removes it: a leaked key works until its line is gone). Both lines end with the
   same name, so it is found by the old key itself, never by eye:

```bash
OLD=$(cut -d' ' -f2 /root/.ssh/pilotix_github_deploy.old.pub)
[ -n "$OLD" ] && cp -p /root/.ssh/authorized_keys /root/.ssh/authorized_keys.before && grep -vF "$OLD" /root/.ssh/authorized_keys.before > /root/.ssh/authorized_keys && echo "OLD KEY REMOVED"
```

   No « OLD KEY REMOVED » line: the old key still opens the server, do not stop here.

   Keep the SSH window open, check a second one still gets in, then delete the `.old` and `.before` files. If it leaked, this step
   comes right after step 1: a deploy waits for step 2, the site does not.

### 2.2 The server's own access to the code

`deploy/install.sh` and `update.sh` read the code from GitHub over SSH (`git@github.com:…`), so the server's root should hold
an SSH key GitHub accepts. **Not seen from here** (nothing in the code makes it): the owner looks at GitHub › the repository ›
Settings › Deploy keys, and at his account › SSH keys. It must be a **deploy key, read only**. If it can write, or is a key of the
whole account, a leak of the server lets someone change the code: replace it with a read-only one. Order: look at which file
`/root/.ssh` uses (`ssh -v git@github.com` says it), make the new key under **another name** (`ssh-keygen -t ed25519 -N '' -f
/root/.ssh/pilotix_code`: never over the old file, no passphrase or the night update stops), add its `.pub` on GitHub, point `/root/.ssh/config` to it, check
`git -C /opt/pilotix fetch`, and only then delete the old one on GitHub.

## 3. In the control room (kept sealed in the database, `platform.settings`)

Who can read them: nobody on a screen (a saved key is never shown again); the server with `DATA_KEY`. Each is changed on
its page, without a restart, at the next use. Make the new key at the provider, save it, press the page's test when it has one, then
delete the old one.

| Setting | Where | Provider; if it leaks |
|---|---|---|
| `pilot_key`, `pilot_voice_key`, `openai_key` | Pilot AI › Les 3 IA | The three AI companies: someone spends on Pilotix's account |
| `spy_key_scrapecreators`, `spy_key_searchapi` | Pilot AI › « La clé de recherche de Pilotix » | The two search services: credits used up |
| `social_secrets` | Pilot AI › « Comptes Meta et TikTok des boutiques » | The **app secrets** of Pilotix's Meta and TikTok apps: false Meta messages accepted as true. Whether Meta keeps the old secret alive for a while after « Reset » was not checked: do it at night, the page open, and paste the new one at once |
| `social_apps` (its `verifyToken`) | same page | Made by Pilotix, only checked when the webhook's address is saved at Meta. « Changer le jeton » on that page makes a new one (owner, managers): Meta's messages go on, nothing to do at Meta until the address is saved there again, then with the new one. Alone it lets nobody send a message: those are signed with the app secret |
| `cloudflare_turnstile` | Réglages › « Cloudflare (robots) » › « Remplacer par un nouveau » | Cloudflare token limited to Turnstile: the anti-robot boxes changed |
| `whatsapp_otp` | Réglages › « Code WhatsApp » | Meta system-user token: WhatsApp messages sent as Pilotix |
| `photo_store` | Pilot AI › « Stockage des photos HD (Cloudflare R2) » | The R2 bucket: photos read or deleted. Two keys possible at Cloudflare |
| `backup_offsite` | Sauvegardes › « Copie hors du serveur » | §1.4 |
| `courier_test_keys` | Sociétés de livraison › the company's test | Test accounts of the couriers |
| `fraud_reputation_pepper` | Made by the server, no page | **Never change it**: the fake-order network would forget every number. Alone it shows no number |

Three kinds of secrets are not settings:

| Column | How it is replaced |
|---|---|
| `platform.accounts.totp_secret` (a shop person's second step) | The person turns it off, then on; or an administrator resets it |
| `platform.staff.totp_secret` (the control room's second step) | The person turns it off with a code of the app, then on. **Phone lost**: another owner, Équipe Pilotix › « Téléphone perdu », once sure who is asking (kept in the journal; the person's sessions end, an e-mail tells them). **The only owner lost the phone**: on the server, below |
| `platform.social_links.token`, `platform.social_assets.token` | The shop links its Meta / TikTok account again |
| `platform.turnstile_widgets.secret` | Réglages › « Cloudflare (robots) » › « Changer les clés secrètes » (owner): every widget at once, no cut, Cloudflare accepts the old ones 2 more hours and no second change meanwhile. Rotated in Cloudflare by hand: Pilotix takes the new one by itself within the hour (never « invalidate immediately » there: the forms would be refused meanwhile). A leak lets someone check anti-robot answers, not read data |

**The only owner of the control room lost the phone.** Whoever opens the server as root can do it, nobody else. Type the owner's
e-mail in the first line; « UPDATE 1 » = done (« UPDATE 0 »: not that e-mail, or the app was not on). Then the password, and the
e-mailed code; add the app again on the new phone. Better: a second owner account, kept for that day.

```bash
cd /opt/pilotix; WHO='owner@example.com'
echo "UPDATE platform.staff SET totp_secret = NULL, totp_on = false, totp_step = NULL, token_version = token_version + 1 WHERE email = lower(:'who') AND totp_on;" | docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec -T postgres psql -v ON_ERROR_STOP=1 -v who="$WHO" -U pilotix -d pilotix
```

## 4. In each shop

Kept sealed in the shop's settings, `delivery_companies` and `push_keys`, except the webhook keys of the line that names them.

The shop's administrator changes them, without a restart. What leaks is that shop's only.

| Secret | Where in Pilotix |
|---|---|
| A courier's API keys (`delivery_companies.credentials`: ZR, Yalidine, Ecotrack, Noest, Maystro…) | Livraison › the company. The new key is made in the courier's own space (or asked from the courier). A leaked key creates and cancels parcels, and reads the customers' names and phones |
| Messages: `secret_dellal_page_token`, `secret_dellal_ig_token`, `secret_dellal_wa_token`, `secret_dellal_wa_pin`, `secret_dellal_meta_app_secret`, `secret_dellal_tiktok_token`, `secret_dellal_ai_key` | Pilot Message › Réglages |
| Ads: `secret_meta_token`, `secret_tiktok_ads_token` | the ads page: link the account again |
| Landing pages: `secret_pixel_…`, `secret_landing_capi_token`, `secret_landing_turnstile`; `landing_secret` (made by Pilotix, no page) | the landing pages' settings |
| SMS: `secret_notify_sms`, `secret_notify_sms_sign` | Pilot Automations › Réglages |
| AI Spy and Studio with the shop's own keys: `secret_spy_scrapecreators`, `secret_spy_searchapi`, `secret_studio_key` | the settings of each page |
| The keys of the webhooks (`?key=`) | [webhook-keys.md](webhook-keys.md) |
| The notifications' key pair (`push_keys`) | Made by Pilotix, no page. A new pair = every device turns its notifications on again. Its private half is kept sealed (R-11d). « Illisible : … push_keys » in the Doctor (`DATA_KEY` lost, or not the one of the copy restored): put the right key back (§1.5). Lost for good: that shop's line of `push_keys` has to be deleted by hand (a new pair is then made by itself) and its people turn notifications on again |

## 5. Accounts that open everything

Not keys of the code, but each one is worth more than all the lines above. A strong password of its own and two-step login
on each: **Contabo** (the server's console), **Cloudflare** (the domain), **GitHub** (code and deploy), **Backblaze**
(copies), **Google Cloud / Firebase**, **Brevo**, **Meta for Developers**, **the domain's registrar**, and the e-mail address that
receives their « forgot password ».

Caddy's HTTPS certificates and their keys (volume `caddydata`) are made and renewed by Caddy itself: nothing to do.

## Gaps found (each its own change, ledger)

| Row | Gap |
|---|---|
| R-11c | The lines that save today's phone app key on its own are written and rehearsed (§2.1). **Not done yet on GitHub**: only the owner can put the secret (decision D46) |
| R-11f | A new phone app key after a leak: the way is written (§2.1) and `mobile.yml` accepts it once. Rehearsed with made-up apps only: no real app was built with another key |

## Rehearsal

`node scripts/keys-rehearsal.mjs` after `bash scripts/staging-local.sh` (Docker, made-up keys, the demo shop).

Done on 22 Dec 2026 (23 s, PASSED; again the same day with the planned change, 36 s, PASSED):

| Key | Seen |
|---|---|
| `JWT_SECRET` | A browser's and the phone app's logins refused at once (401); the same password opens again; a saved courier key still works; the old key back = the old logins work again |
| `JWT_SECRET`, planned (R-11a) | With the old key and an end date 15 s away: the browser and the phone app logins made before still open Pilotix; the date reached, they are refused with no restart; a login made during the change goes on, also once both lines are taken away |
| `SMTP_PASS` (the outside key) | With a made-up provider that takes two keys (Brevo's own page not checked): both work during the change; after the old one is deleted, the new one logs in, the old one is refused, and a « Mot de passe oublié » e-mail leaves |
| `POSTGRES_PASSWORD` | PostgreSQL first, then the server: Pilotix works, the old password is refused |
| `DATA_KEY` (R-11b) | Changed alone, a saved courier key is unreadable (its webhook refused). With the old one beside: it works at once, every saved secret in use moves to the new key, it still works once the old one is taken away; then back, the two keys the other way round |

The server gave no answer for about 2 s at each restart. On the real server count more (Docker makes the box again, and
PostgreSQL's too for its password). The lines of §1.1 and §1.2 were also run as
written against `deploy/docker-compose.yml` (PostgreSQL's box alone). §2.1's « Today's app key saved on its own » and `mobile.yml`'s own step were run as written with
made-up keys (`scripts/appkey-save-test.mjs`, in CI too): with the saved key and another deploy key, the same certificate and the
same private key. **Not rehearsed**: a restart of all the boxes, the providers' own pages, the rest of §2.1, and the AI assistants' links on a running server (their planned change is tested in `mcp.test.ts`; `apps/server/src/mcp.ts` signs them with
`JWT_SECRET`).
