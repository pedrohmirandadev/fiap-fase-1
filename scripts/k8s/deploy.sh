#!/usr/bin/env bash
# Deploy da API no cluster provisionado pelo Terraform (infra/).
# Ordem: ConfigMap/Secret -> Job de migração e seed -> Mailpit, Deployment, Service e HPA -> rollout.
#
# Variáveis:
#   IMAGE         imagem da API (padrão: oficina-api:local)
#   BUILD_IMAGE   "true" para construir a imagem antes do deploy
#   KIND_CLUSTER  nome do cluster kind para carregar a imagem local (padrão: oficina)
#   NAMESPACE     namespace criado pelo Terraform (padrão: oficina)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${IMAGE:-oficina-api:local}"
NAMESPACE="${NAMESPACE:-oficina}"
KIND_CLUSTER="${KIND_CLUSTER:-oficina}"
TIMEOUT="${TIMEOUT:-300s}"

if [[ "${BUILD_IMAGE:-false}" == "true" ]]; then
  echo "==> Construindo $IMAGE"
  docker build --target runtime -t "$IMAGE" "$ROOT"
fi

# Importa a imagem direto no containerd de cada nó do kind (dispensa o CLI do kind e registry).
load_into_kind() {
  local nodes
  nodes="$(docker ps --filter "label=io.x-k8s.kind.cluster=${KIND_CLUSTER}" --format '{{.Names}}')"
  [[ -n "$nodes" ]] || { echo "Nenhum nó do cluster kind '${KIND_CLUSTER}' encontrado"; exit 1; }
  for node in $nodes; do
    echo "    -> $node"
    docker save "$IMAGE" | docker exec -i "$node" ctr --namespace=k8s.io images import --digests --snapshotter=overlayfs - >/dev/null
  done
}

if [[ "$(kubectl config current-context)" == "kind-${KIND_CLUSTER}" && "${SKIP_IMAGE_LOAD:-false}" != "true" ]]; then
  echo "==> Carregando $IMAGE nos nós do kind"
  load_into_kind
fi

echo "==> Verificando recursos criados pelo Terraform"
kubectl get namespace "$NAMESPACE" >/dev/null
kubectl -n "$NAMESPACE" get secret postgres-credentials >/dev/null
kubectl -n "$NAMESPACE" rollout status statefulset/postgres --timeout="$TIMEOUT"

rendered="$(mktemp)"
trap 'rm -f "$rendered"' EXIT
kubectl kustomize "$ROOT/k8s" | sed "s#image: oficina-api:local#image: ${IMAGE}#g" > "$rendered"

echo "==> Aplicando configuração e executando migrações"
kubectl apply -f "$rendered" -l app.kubernetes.io/component=config
kubectl -n "$NAMESPACE" delete job oficina-db-migrate --ignore-not-found --wait=true
kubectl apply -f "$rendered" -l app.kubernetes.io/component=migration
if ! kubectl -n "$NAMESPACE" wait --for=condition=complete job/oficina-db-migrate --timeout="$TIMEOUT"; then
  kubectl -n "$NAMESPACE" logs job/oficina-db-migrate --all-containers --tail=100 || true
  exit 1
fi

echo "==> Aplicando todos os manifestos"
kubectl apply -f "$rendered"
# Reinicia os pods quando ConfigMap ou Secret mudam sem troca de imagem.
if [[ "${RESTART:-false}" == "true" ]]; then kubectl -n "$NAMESPACE" rollout restart deployment/oficina-api; fi
kubectl -n "$NAMESPACE" rollout status deployment/mailpit --timeout="$TIMEOUT"
kubectl -n "$NAMESPACE" rollout status deployment/oficina-api --timeout="$TIMEOUT"
kubectl -n "$NAMESPACE" get deploy,pods,svc,hpa,jobs -o wide
