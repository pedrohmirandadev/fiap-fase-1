# Checklist de entrega: Tech Challenge Fase 2

Situação em 14/12/2026, branch `feat/fase-2-tech-challenge` ([PR nº 11](https://github.com/pedrohmirandadev/fiap-fase-1/pull/11)).

## 1. O que já está implementado e verificado

| Requisito do enunciado | Situação | Como foi verificado |
| --- | --- | --- |
| Clean Code / Clean Architecture | ✅ | Camadas mantidas; novos casos de uso, portas (`Mailer`) e adaptadores sem acoplamento ao framework |
| Testes automatizados dos fluxos críticos | ✅ | 260 testes, 0 falhas, 100% de linhas e 99% de funções; mínimo de 90% por arquivo (inclui PostgreSQL real) |
| API: abertura de OS com cliente, veículo, serviços e peças | ✅ | Testes + smoke test no Compose e no Kubernetes |
| API: consulta de status | ✅ | `GET /work-orders/{id}/status` e `GET /public/work-orders/{code}/status` |
| API: aprovação de orçamento por notificação externa | ✅ | `POST /webhooks/quote-decisions` com `X-Webhook-Token` (401 sem token, 200 com token) |
| API: listagem ordenada, mais antigas primeiro, sem finalizadas/entregues | ✅ | Teste de contrato em memória e no PostgreSQL |
| Atualização de status por e-mail | ✅ | E-mails recebidos no Mailpit (Compose e Kubernetes) |
| Exclusão lógica de cliente, veículo e OS | ✅ | Contrato em memória e no PostgreSQL, concorrência, migração de banco com dados e seed reexecutado |
| Dockerfile e docker-compose | ✅ | `docker compose up --build`: migração, seed, API saudável e Mailpit |
| Manifestos K8s: Deployment, Service, ConfigMap, Secret, HPA | ✅ | Aplicados em cluster kind; rollout e smoke test aprovados |
| HPA por CPU/memória | ✅ | Teste de carga k6: 2 → 4 → 6 réplicas, 14.852 OS, 0% de erro |
| Terraform: cluster Kubernetes + banco de dados | ✅ | `terraform validate` e `apply` executados (Terraform 1.17 em container) |
| Pipeline CI/CD (build, testes, imagem, deploy no cluster, banco, manifestos) | ⚠️ | Primeira execução no GitHub: build, testes e imagem passaram; o SonarQube reprovou por um bug em `migrations.ts`, já corrigido. **O deploy no Kubernetes ainda não rodou no GitHub** (passo 2) |
| README com solução, arquitetura, instruções e links | ⚠️ | Completo, **falta o link do vídeo** (passo 6) |
| Collection das APIs | ✅ | Insomnia atualizado (`docs/insomnia/oficina-insomnia.json`) + OpenAPI em `/openapi` |

## 2. Passo a passo do que falta antes da entrega

### Passo 1: revisar e enviar a branch

- [ ] Revisar o diff da branch `feat/fase-2-tech-challenge` com o grupo.
- [x] Fazer push e abrir o PR para `main`.
- [ ] Preencher o título e a descrição do PR nº 11.

### Passo 2: validar a pipeline no GitHub (primeira execução real)

- [ ] Confirmar que o PR dispara o workflow **CI/CD** e que todos os jobs passam: Build da aplicação, Testes e cobertura, SonarQube, Quality Gate, Imagem Docker e Deploy no Kubernetes.
- [ ] Se o job de deploy falhar, verificar o passo "Coletar logs em caso de falha" e o resumo da execução. Pontos que só a primeira execução no runner confirma: criação do cluster kind pelo provider Terraform no Ubuntu e importação da imagem com `ctr` nos nós.
- [ ] Depois do merge na `main`, confirmar a publicação da imagem em **Packages** (`ghcr.io/pedrohmirandadev/fiap-fase-1`). Se o push no GHCR falhar com permissão negada, em **Settings → Actions → General → Workflow permissions** permita leitura e escrita, ou deixe o pacote com acesso ao repositório.
- [ ] Em **Settings → Branches**, marcar `Quality Gate` e `Deploy no Kubernetes` como checks obrigatórios da `main` (opcional, mas mostra governança no vídeo).

### Passo 3: preparar o ambiente local para a gravação

- [ ] Instalar o Terraform (macOS: `brew tap hashicorp/tap && brew install hashicorp/tap/terraform`) e conferir `kubectl` e Docker. O CLI do kind não é necessário.
- [ ] Dar ao Docker Desktop pelo menos 4 GB de memória e 4 CPUs (o teste de carga usa até 6 réplicas da API).
- [ ] Ensaiar o fluxo completo uma vez:

  ```bash
  terraform -chdir=infra init && terraform -chdir=infra apply -auto-approve
  export KUBECONFIG="$(terraform -chdir=infra output -raw kubeconfig_path)"
  BUILD_IMAGE=true ./scripts/k8s/deploy.sh
  ./scripts/k8s/smoke-test.sh
  ```

- [ ] Importar `docs/insomnia/oficina-insomnia.json` no Insomnia e selecionar o ambiente **Kubernetes (kind)**.

### Passo 4: gravar o vídeo (até 15 minutos)

Roteiro sugerido (o enunciado exige deploy, CI/CD, consumo das APIs e escalabilidade automática):

| Tempo | Conteúdo |
| --- | --- |
| 0:00 a 1:30 | Problema, objetivos da fase e desenho da arquitetura (README) |
| 1:30 a 3:00 | Código: camadas, novos casos de uso, e-mail por evento de domínio, testes e cobertura |
| 3:00 a 5:00 | Infra: `terraform apply` (cluster, metrics-server, PostgreSQL) e `deploy.sh` (Job de migração, Deployment, Service, ConfigMap, Secret, HPA); `kubectl get all,hpa -n oficina` |
| 5:00 a 7:00 | CI/CD: execução no GitHub Actions (iniciar manualmente com `load_test` marcado), jobs e resumo com o estado do cluster |
| 7:00 a 11:00 | APIs no Insomnia: login → abrir OS com dados do cliente/veículo → status → avançar diagnóstico e orçamento → e-mails no Mailpit (`http://localhost:30025`) → aprovar pelo webhook (mostrar 401 sem token) → listagem ordenada → finalizar e mostrar que a OS sai da fila |
| 11:00 a 14:00 | Escalabilidade: `kubectl apply -k k8s/load-test`, em outro terminal `kubectl -n oficina get hpa -w` e `kubectl -n oficina get pods -w`; mostrar réplicas subindo e o resumo do k6 |
| 14:00 a 15:00 | Encerramento e `terraform destroy` |

- [ ] Publicar no YouTube ou Vimeo como **público** ou **não listado** e conferir a duração (até 15 minutos).

### Passo 5: desenho da arquitetura para o PDF

- [ ] Exportar os diagramas Mermaid do README como imagem (por exemplo em https://mermaid.live → PNG/SVG) ou redesenhá-los no draw.io/Miro. O desenho precisa mostrar os recursos escolhidos: cluster kind, namespace, Deployment + HPA, Service, ConfigMap/Secret, Job de migração, StatefulSet do PostgreSQL, metrics-server, Mailpit e a pipeline do GitHub Actions.

### Passo 6: atualizar o README com o link do vídeo

- [ ] Substituir `_a publicar_` na seção "Vídeo de demonstração" do `README.md` pelo link e fazer commit na `main`.

### Passo 7: acesso ao repositório

- [ ] Em **Settings → Collaborators**, adicionar o usuário **`soat-architecture`** (obrigatório se o repositório for privado; recomendado mesmo se for público) e confirmar que o convite foi enviado.

### Passo 8: PDF para o portal do aluno

- [ ] Preencher o modelo [`entrega-fase2.md`](entrega-fase2.md) com integrantes, link do repositório, desenho da arquitetura e link do vídeo.
- [ ] Exportar em PDF e enviar no portal do aluno antes do prazo.

## 3. Decisões que o grupo deve conhecer

- **Cluster local (kind) em vez de nuvem.** O enunciado aceita "local ou cloud". A escolha evita custos e funciona igual no computador e no CI. Migrar para EKS/GKE/AKS exigiria trocar o Terraform do cluster e usar o GHCR como registry (a imagem já é publicada).
- **Deploy em ambiente efêmero no CI.** Cada execução cria o cluster com Terraform, faz o deploy completo, testa e destrói tudo. Assim a pipeline realmente executa "deploy no cluster", "deploy do banco" e "aplicação dos manifestos" sem depender de credenciais externas.
- **`k8s/secret.yaml` versionado com valores fictícios**, como o `docker-compose.yml` da Fase 1, para a avaliação funcionar sem configuração. A pipeline gera valores aleatórios. Em produção, o Secret deve ser criado fora do Git.
- **E-mail via Mailpit** nos ambientes de demonstração. Para enviar e-mails reais, configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` e `MAIL_FROM` (ConfigMap + Secret).
- **Webhook com token compartilhado** (`X-Webhook-Token`), comparado em tempo constante. Uma evolução seria assinatura HMAC do corpo.
- **Excluir não apaga.** `DELETE` de cliente ou veículo esconde o registro e suas OS, que continuam no banco. Os dados pessoais também continuam; a eliminação prevista na LGPD exigiria anonimização ([política](../ddd/exclusoes.md)).
- **A listagem esconde OS finalizadas e entregues sem apagá-las.** Elas continuam acessíveis por `GET /work-orders/{id}` e pelo filtro explícito `?status=FINISHED|DELIVERED`.

## 4. Melhorias opcionais (fora do escopo obrigatório)

- Atualizar a evidência de cobertura em `docs/testing/` com a execução da Fase 2 no GitHub Actions.
- Gerar novamente o relatório de vulnerabilidades (`bun audit` passou sem achados com a nova dependência `nodemailer`).
- Adicionar Ingress e TLS, backend remoto para o state do Terraform e um ambiente em nuvem.
