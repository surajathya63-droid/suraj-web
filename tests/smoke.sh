#!/usr/bin/env bash
# Smoke test for the DEPLOYED checkout function. Run it from your own computer (it needs internet access
# to Supabase). It creates no orders: every request here is either a read or is rejected by validation.
#
#   bash tests/smoke.sh
set -u
URL="https://nskywauktmzcbrvdomun.supabase.co/functions/v1/checkout"
ORIGIN="https://surajathya63-droid.github.io"
fail=0

check() { # name, expected substring, actual
  if [[ "$3" == *"$2"* ]]; then echo "PASS $1"; else echo "FAIL $1"; echo "     expected to contain: $2"; echo "     got: $3"; fail=1; fi
}
post() { curl -s -m 20 -H "Origin: $ORIGIN" -H "Content-Type: application/json" -w ' HTTP:%{http_code}' -d "$1" "$URL"; }

out=$(curl -s -m 25 -H "Origin: $ORIGIN" -w ' HTTP:%{http_code}' "$URL")
check "GET returns config" '"paypal_enabled"' "$out"
check "GET returns HTTP 200" 'HTTP:200' "$out"
if [[ "$out" == *'"rate":null'* ]]; then
  echo "WARN exchange rate is null: the rate source could not be reached. Prices still work in INR/USD fixed prices, but conversions are unavailable."
else
  check "GET returns a real exchange rate with a date and source" '"source":"frankfurter.dev"' "$out"
fi
echo "     rate/config response: $out"

check "rejects a bad email"        'invalid_email'          "$(post '{"action":"create","package_slug":"starter-website","name":"T","email":"nope","country":"US","accepted_terms":true}')"
check "rejects missing terms"      'terms_required'         "$(post '{"action":"create","package_slug":"starter-website","name":"T","email":"t@example.com","country":"US","accepted_terms":false}')"
check "refuses a blocked country"  'country_not_supported'  "$(post '{"action":"create","package_slug":"starter-website","name":"T","email":"t@example.com","country":"RU","accepted_terms":true}')"
check "refuses an unknown package" 'package_not_found'      "$(post '{"action":"create","package_slug":"does-not-exist","name":"T","email":"t@example.com","country":"US","accepted_terms":true}')"
check "refuses a foreign origin"   'origin_not_allowed'     "$(curl -s -m 20 -H 'Origin: https://evil.example' "$URL")"
check "capture of unknown order"   'order_not_found'        "$(post '{"action":"capture","paypal_order_id":"UNKNOWN12345"}')"

echo
[[ $fail -eq 0 ]] && echo "All smoke checks passed." || { echo "Some smoke checks failed."; exit 1; }
