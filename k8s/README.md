# Manifestos Kubernetes

Aplicados no namespace `oficina`, criado pelo Terraform junto com o PostgreSQL (`infra/`).

| Arquivo | Recursos |
| --- | --- |
| `configmap.yaml` | ConfigMap `oficina-api-config`: porta, host do banco, CORS, URL pública, e-mail do admin e SMTP |
| `secret.yaml` | Secret `oficina-api-secrets`: `JWT_SECRET`, `ADMIN_PASSWORD`, `QUOTE_WEBHOOK_TOKEN`, `SMTP_USER`, `SMTP_PASSWORD` (valores fictícios; a pipeline gera valores aleatórios) |
| `migration-job.yaml` | Job `oficina-db-migrate`: migrações com lock consultivo e seed idempotente |
| `api-deployment.yaml` | Deployment `oficina-api`: probes, rolling update sem indisponibilidade, usuário não root, sistema de arquivos somente leitura, requests 100m/192Mi e limites 500m/384Mi |
| `api-service.yaml` | Service `oficina-api` (NodePort 30080) |
| `api-hpa.yaml` | HPA `oficina-api`: 2 a 6 réplicas, CPU 60% e memória 80% |
| `mailpit.yaml` | Deployment e Service `mailpit` (SMTP 1025 e interface em NodePort 30025) |
| `load-test/` | Job k6 e script para demonstrar o autoescalonamento |

A `DATABASE_URL` é montada no próprio pod a partir do Secret `postgres-credentials` (Terraform) e do `DB_HOST`/`DB_PORT` do ConfigMap.

Deploy recomendado (aplica configuração, aguarda a migração e só então sobe a API):

```bash
BUILD_IMAGE=true ./scripts/k8s/deploy.sh
```

Aplicação direta: `kubectl apply -k k8s` (requer a imagem `oficina-api:local` disponível nos nós).
