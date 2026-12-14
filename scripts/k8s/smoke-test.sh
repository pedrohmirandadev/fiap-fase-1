#!/usr/bin/env bash
# Teste de fumaça do ambiente implantado: saúde, abertura de OS, status, webhook, fila e e-mail.
set -euo pipefail

API_URL="${API_URL:-http://localhost:30080}"
MAILPIT_URL="${MAILPIT_URL:-http://localhost:30025}"
NAMESPACE="${NAMESPACE:-oficina}"
secret() { kubectl -n "$NAMESPACE" get secret oficina-api-secrets -o "jsonpath={.data.$1}" | base64 -d; }
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@oficina.local}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-$(secret ADMIN_PASSWORD)}"
WEBHOOK_TOKEN="${WEBHOOK_TOKEN:-$(secret QUOTE_WEBHOOK_TOKEN)}"
json() { python3 -c "import sys, json; print(json.load(sys.stdin)$1)"; }

for attempt in $(seq 1 30); do
  curl -fsS "$API_URL/health" >/dev/null 2>&1 && break
  [[ "$attempt" == 30 ]] && { echo "API indisponível em $API_URL"; exit 1; }
  sleep 2
done
echo "==> Saúde: $(curl -fsS "$API_URL/health")"

login_body="$(python3 -c 'import json, sys; print(json.dumps({"email": sys.argv[1], "password": sys.argv[2]}))' "$ADMIN_EMAIL" "$ADMIN_PASSWORD")"
token="$(curl -fsS -X POST "$API_URL/api/v1/auth/login" -H 'content-type: application/json' -d "$login_body" | json '["token"]')"
auth=(-H "authorization: Bearer $token" -H 'content-type: application/json')
service_id="$(curl -fsS "${auth[@]}" "$API_URL/api/v1/services" | json '[0]["id"]')"

order_body="$(python3 - "$service_id" <<'PY'
import json, random, sys
digits = [random.randint(0, 9) for _ in range(9)]
def check(values):
    return (sum(value * (len(values) + 1 - index) for index, value in enumerate(values)) * 10 % 11) % 10
digits.append(check(digits)); digits.append(check(digits))
letters = ''.join(random.choice('ABCDEFGHJKLMNPRSTUVWXYZ') for _ in range(3))
print(json.dumps({
  "customer": {"name": "Cliente do smoke test", "document": ''.join(map(str, digits)), "email": "smoke@example.test"},
  "vehicle": {"plate": f"{letters}{random.randint(0, 9)}A{random.randint(10, 99)}", "brand": "Fiat", "model": "Argo", "year": 2023},
  "complaint": "Validação do deploy", "items": [{"type": "SERVICE", "id": int(sys.argv[1]), "quantity": 1}]
}))
PY
)"
order="$(curl -fsS "${auth[@]}" -X POST "$API_URL/api/v1/work-orders" -d "$order_body")"
id="$(echo "$order" | json '["id"]')"
code="$(echo "$order" | json '["trackingCode"]')"
echo "==> OS aberta: id=$id"
for status in DIAGNOSIS AWAITING_APPROVAL; do
  curl -fsS "${auth[@]}" -X POST "$API_URL/api/v1/work-orders/$id/status" -d "{\"status\":\"$status\"}" >/dev/null
done
decision="$(python3 -c 'import json, sys; print(json.dumps({"trackingCode": sys.argv[1], "approved": True, "quoteVersion": 1, "source": "smoke-test"}))' "$code")"
unauthorized="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API_URL/api/v1/webhooks/quote-decisions" -H 'content-type: application/json' -d "$decision")"
[[ "$unauthorized" == "401" ]] || { echo "Webhook sem token deveria retornar 401, retornou $unauthorized"; exit 1; }
curl -fsS -X POST "$API_URL/api/v1/webhooks/quote-decisions" -H 'content-type: application/json' -H "x-webhook-token: $WEBHOOK_TOKEN" -d "$decision" >/dev/null
status="$(curl -fsS "$API_URL/api/v1/public/work-orders/$code/status" | json '["status"]')"
[[ "$status" == "IN_PROGRESS" ]] || { echo "Status esperado IN_PROGRESS, recebido $status"; exit 1; }
echo "==> Orçamento aprovado via webhook; status: $status"
first="$(curl -fsS "${auth[@]}" "$API_URL/api/v1/work-orders?limit=1" | json '[0]["status"]')"
echo "==> Primeiro item da fila ativa: $first"
emails="$(curl -fsS "$MAILPIT_URL/api/v1/search?query=to:smoke@example.test" | json '["messages_count"]')"
[[ "$emails" -ge 4 ]] || { echo "Esperados ao menos 4 e-mails de status, encontrados $emails"; exit 1; }
echo "==> E-mails de status entregues ao Mailpit: $emails"
echo "Smoke test concluído."
