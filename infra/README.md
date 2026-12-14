# Infraestrutura como código (Terraform)

Provisiona um cluster Kubernetes local com [kind](https://kind.sigs.k8s.io/) e o banco de dados da aplicação. Não depende de conta em nuvem: a mesma configuração roda no computador do avaliador e no runner do GitHub Actions.

## Recursos criados

| Recurso Terraform | O que cria |
| --- | --- |
| `kind_cluster.this` | Cluster `oficina` com 1 control-plane e `worker_count` workers (padrão 1). As portas 30080 (API) e 30025 (Mailpit) do nó são publicadas em `127.0.0.1` |
| `helm_release.metrics_server` | metrics-server no `kube-system` (com `--kubelet-insecure-tls`, exigido pelo kind), fonte das métricas do HPA |
| `kubernetes_namespace_v1.app` | Namespace `oficina` |
| `random_password.db` | Senha do banco (usada quando `db_password` não é informada) |
| `kubernetes_secret_v1.postgres` | Secret `postgres-credentials` com `POSTGRES_DB`, `POSTGRES_USER` e `POSTGRES_PASSWORD`, lido pela API e pelo Job de migração |
| `kubernetes_service_v1.postgres` | Service `postgres:5432` interno ao cluster |
| `kubernetes_stateful_set_v1.postgres` | PostgreSQL 17 com probes `pg_isready`, limites de recursos e PVC de 1 GiB |

## Como aplicar

Pré-requisitos: Docker em execução, Terraform 1.6+ e kubectl.

```bash
terraform -chdir=infra init
terraform -chdir=infra plan
terraform -chdir=infra apply
export KUBECONFIG="$(terraform -chdir=infra output -raw kubeconfig_path)"
kubectl get nodes
kubectl -n oficina get statefulset,svc,secret
```

O provider grava o kubeconfig em `infra/oficina-config` (ignorado pelo Git). Em seguida, faça o deploy da aplicação com `./scripts/k8s/deploy.sh` (veja o [README principal](../README.md#deploy-no-kubernetes)).

## Variáveis

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `cluster_name` | `oficina` | Nome do cluster (contexto `kind-<nome>`) |
| `node_image` | `null` | Imagem `kindest/node` (versão do Kubernetes); nulo usa a do provider |
| `worker_count` | `1` | Workers além do control-plane (0 a 3) |
| `api_node_port` / `mailpit_node_port` | `30080` / `30025` | Portas publicadas no host |
| `namespace` | `oficina` | Namespace da aplicação |
| `metrics_server_chart_version` | `3.13.0` | Versão do chart do metrics-server |
| `postgres_image` | `postgres:17-alpine` | Imagem do banco |
| `db_name` / `db_user` | `oficina` | Banco e usuário |
| `db_password` | `null` | Senha; nula gera uma aleatória |
| `db_storage_size` | `1Gi` | Volume do banco |

Copie `terraform.tfvars.example` para `terraform.tfvars` para alterar valores. O state fica local (`terraform.tfstate`, ignorado pelo Git); em equipe, configure um backend remoto.

## Saídas

`cluster_name`, `kubectl_context`, `kubeconfig_path`, `namespace`, `database_host`, `database_secret`, `api_url` e `mailpit_url`.

## Remover

```bash
terraform -chdir=infra destroy
```
