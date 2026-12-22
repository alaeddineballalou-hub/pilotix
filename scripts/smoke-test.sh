#!/usr/bin/env bash
# End-to-end check of a running Pilotix server filled with the demo shop (npm run seed:demo -w @pilotix/server).
# DATABASE_URL: the server's database (one value no page writes any more is put there by hand).
set -euo pipefail
API="${API:-http://localhost:3000/api}"
PASS="demo-pilotix"

j() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s);const v=eval('o'+process.argv[1]);console.log(typeof v==='object'?JSON.stringify(v):v)})" "$1"; }
login() { curl -fsS -X POST "$API/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$1\",\"password\":\"$PASS\"}" | j .token; }
rpc() { local tok=$1 name=$2 body=${3:-'{}'}; curl -fsS -X POST "$API/rpc/$name" -H "Authorization: Bearer $tok" -H 'Content-Type: application/json' -d "$body"; }
code() { local tok=$1 name=$2 body=${3:-'{}'}; curl -s -o /dev/null -w '%{http_code}' -X POST "$API/rpc/$name" -H "Authorization: Bearer $tok" -H 'Content-Type: application/json' -d "$body"; }

echo "→ health";                     curl -fsS "$API/health" >/dev/null
echo "→ wrong password refused";     [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/auth/login" -H 'Content-Type: application/json' -d '{"email":"admin@demo.pilotix.dz","password":"nope"}')" = 401 ]
echo "→ no token refused";           [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/rpc/orders.list" -H 'Content-Type: application/json' -d '{}')" = 401 ]
ADMIN=$(login admin@demo.pilotix.dz); CONF=$(login samira@demo.pilotix.dz); DEPOT=$(login karim@demo.pilotix.dz); LIV=$(login lamine@demo.pilotix.dz)
echo "→ Android login persists across shifts; logout still revokes only that device"
PHONE=$(curl -fsS -A 'Android PilotixApp' -X POST "$API/auth/login" -H 'Content-Type: application/json' -d '{"email":"samira@demo.pilotix.dz","password":"demo-pilotix"}' | j .token)
# a phone session lives 7 days and moves on at each use (P1-07c, the owner's D34 « A »: core/appsession.ts › APP_SESSION)
echo "$PHONE" | node -e "const t=JSON.parse(Buffer.from(require('fs').readFileSync(0,'utf8').split('.')[1],'base64url')); if(t.exp-t.iat!==7*86400||t.app!==1) process.exit(1)"
curl -fsS -X POST "$API/auth/logout" -H "Authorization: Bearer $PHONE" -H 'Content-Type: application/json' -d '{}' >/dev/null
[ "$(code "$PHONE" me.get)" = 401 ] && [ "$(code "$CONF" me.get)" != 401 ] || exit 1
echo "→ orders.list";                [ "$(rpc "$CONF" orders.list '{"pageSize":5}' | j .total)" -ge 100 ]
echo "→ counts";                     rpc "$ADMIN" orders.counts | grep -q '"conf"'
PID=$(rpc "$ADMIN" orders.list '{"pageSize":1}' | j '.rows[0].items[0].productId')
VID=$(rpc "$ADMIN" orders.list '{"pageSize":1}' | j '.rows[0].items[0].variantId')
echo "→ create order (phone normalized, fee from grid)"
O=$(rpc "$CONF" orders.create "{\"customerName\":\"Test Serveur\",\"phone\":\"+213 661 22 33 44\",\"wilayaId\":16,\"commune\":\"Hydra\",\"items\":[{\"productId\":$PID,\"variantId\":$VID,\"qty\":1}]}")
OID=$(echo "$O" | j .id); [ "$(echo "$O" | j .phone)" = "0661223344" ]; [ "$(echo "$O" | j .deliveryFee)" -gt 0 ]
echo "→ callback needs a date";      [ "$(code "$CONF" orders.setConf "{\"ids\":[$OID],\"status\":\"callback\"}")" = 400 ]
echo "→ confirm";                    rpc "$CONF" orders.setConf "{\"ids\":[$OID],\"status\":\"confirmed\"}" >/dev/null
[ "$(rpc "$CONF" orders.get "{\"id\":$OID}" | j .followStatus)" = "to_prepare" ]
echo "→ confirmation agent cannot ship"; [ "$(code "$CONF" orders.setFollow "{\"ids\":[$OID],\"status\":\"shipped\"}")" = 403 ]
echo "→ depot prepares and ships";   rpc "$DEPOT" orders.setFollow "{\"ids\":[$OID],\"status\":\"prepared\"}" >/dev/null; rpc "$DEPOT" orders.setFollow "{\"ids\":[$OID],\"status\":\"shipped\",\"tracking\":\"T-1\"}" >/dev/null
echo "→ products locked after shipping"; [ "$(code "$CONF" orders.update "{\"id\":$OID,\"items\":[{\"productId\":$PID,\"variantId\":$VID,\"qty\":2}]}")" = 400 ]
echo "→ livreur sees only own orders"
LIVID=$(rpc "$LIV" me.get | j .profile.id)
rpc "$LIV" orders.list '{"pageSize":200}' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s);if(!o.rows.every(r=>r.livreurId===$LIVID))process.exit(1)})"
[ "$(code "$LIV" orders.get "{\"id\":$OID}")" = 403 ]
echo "→ non-admin cannot create users"; [ "$(code "$CONF" users.create '{"name":"X Y","email":"x@y.dz","password":"12345678","roles":["admin"]}')" = 403 ]
echo "→ unknown action";             [ "$(code "$ADMIN" nope.nope)" = 404 ]
echo "→ website webhook"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/hooks/orders/site?key=wrong" -H 'Content-Type: application/json' -d '{}')" = 401 ]
SKU=$(rpc "$ADMIN" orders.get "{\"id\":$OID}" >/dev/null; echo PX-POU-1)
curl -fsS -X POST "$API/hooks/orders/site?key=demo-webhook-key" -H 'Content-Type: application/json' \
  -d "{\"name\":\"Client Site\",\"phone\":\"0770112233\",\"wilaya\":31,\"commune\":\"Oran\",\"items\":[{\"sku\":\"$SKU\",\"qty\":1}]}" | grep -q '"ok":true'
echo "→ grouped action names";       rpc "$ADMIN" dellal.settings.get | grep -q '"verifyToken"'; rpc "$ADMIN" cm.settings.get | grep -q '"replyPublic"'
echo "→ action names with a digit";   rpc "$ADMIN" stats.overview2 '{"from":"2026-01-01T00:00:00.000Z","to":"2026-12-31T23:00:00.000Z"}' | grep -q '"month"'
echo "→ Meta comment webhook (CM AI agent): signed only, answered after the shop's delay"
SECRET=smoke-app-secret
merge() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s).settings;console.log(JSON.stringify(Object.assign(o,JSON.parse(process.argv[1]))))})" "$1"; }
# A boutique's own Meta app secret is no longer typed in the app (Meta is connected in Pilot AI › Comptes, with Pilotix's
# app); one typed before stays where it was written and its webhook still works: written here as it was then (DATABASE_URL).
( cd "$(dirname "$0")/.." && SECRET="$SECRET" node -e "
const { createRequire } = require('module');
const { Client } = createRequire(process.cwd() + '/apps/server/package.json')('pg');
(async () => {
  const pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  // on a server the shops share the tables: the row belongs to the demo shop (shop_id), as in scripts/secrets-test.mjs
  await pg.query(\"INSERT INTO public.settings (shop_id, key, value) VALUES ((SELECT coalesce((SELECT id FROM platform.shops WHERE primary_shop), 1)), 'secret_dellal_meta_app_secret', to_jsonb(\$1::text)) ON CONFLICT (shop_id, key) DO UPDATE SET value = EXCLUDED.value\", [process.env.SECRET]);
  await pg.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
" )
rpc "$ADMIN" cm.settings.save "$(rpc "$ADMIN" cm.settings.get | merge '{"enabled":true,"delaySec":0}')" >/dev/null
BODY='{"object":"page","entry":[{"id":"111","time":1,"changes":[{"field":"feed","value":{"item":"comment","verb":"add","comment_id":"999_smoke1","post_id":"111_999","parent_id":"111_999","message":"ch7al la poussette ?","from":{"id":"5551","name":"Smoke Test"},"created_time":1}}]}]}'
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/hooks/meta" -H 'Content-Type: application/json' --data-binary "$BODY")" = 401 ]
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.*= //')
curl -fsS -X POST "$API/hooks/meta" -H 'Content-Type: application/json' -H "x-hub-signature-256: sha256=$SIG" --data-binary "$BODY" | grep -q '"received":1'
# the demo page has no page token: the agent ran and the comment waits for a person, with the error
ST=new
for i in $(seq 1 30); do
  ST=$(rpc "$CONF" cm.feed '{"tab":"all"}' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const c=JSON.parse(s).rows.find(r=>r.externalId==='999_smoke1');console.log(c?c.status:'none')})")
  [ "$ST" != new ] && [ "$ST" != none ] && break; sleep 0.5
done
[ "$ST" = error ]
echo "→ Delivery AI agent: messages, Meta statuses (signed), SMS gateway hook (key)"
rpc "$CONF" notify.feed '{"tab":"all"}' | grep -q '"counts"'
[ "$(code "$LIV" notify.feed '{}')" = 403 ]
rpc "$ADMIN" notify.settings.get | grep -q '"cases"'
STB='{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[{"field":"messages","value":{"messaging_product":"whatsapp","metadata":{"phone_number_id":"1"},"statuses":[{"id":"wamid.smoke","status":"read","timestamp":"1","recipient_id":"213661223344"}]}}]}]}'
SIG2=$(printf '%s' "$STB" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.*= //')
curl -fsS -X POST "$API/hooks/meta" -H 'Content-Type: application/json' -H "x-hub-signature-256: sha256=$SIG2" --data-binary "$STB" | grep -q '"received":1'
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/hooks/sms?key=wrong" -H 'Content-Type: application/json' -d '{}')" = 401 ]
curl -fsS -X POST "$API/hooks/sms?key=sms-demo-key" -H 'Content-Type: application/json' -d '{"event":"sms:delivered","payload":{"messageId":"none"}}' | grep -qx '{"ok":true}'  # saved, then worked (S-11c2, scripts/hookqueue-test.mjs)
echo "→ AI Spy: the demo competitors' ads, an ad from the extension, settings for admins only"
SPYP=$(rpc "$ADMIN" spy.products | j '.find(p=>p.sku==="PX-POU").id')
[ "$(rpc "$ADMIN" spy.view "{\"productId\":$SPYP}" | j '.ads.length')" -ge 5 ]
rpc "$ADMIN" spy.findings | grep -q '"kind"'
rpc "$ADMIN" spy.ingest "{\"productId\":$SPYP,\"keyword\":\"smoke\",\"count\":1,\"ads\":[{\"id\":\"123456789\",\"pageName\":\"Smoke Shop\",\"body\":\"Poussette 9900 DA\",\"copies\":2,\"platforms\":[\"FACEBOOK\"]}]}" | grep -q '"added":1'
[ "$(code "$CONF" spy.settings.save '{"source":"extension","dailyScan":true,"scanHour":6,"ownPages":"","maxPerKeyword":30,"keys":{}}')" = 403 ]
echo "→ cron needs its key";         [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/hooks/cron?key=x")" = 401 ]
echo "✅ All server checks passed"
