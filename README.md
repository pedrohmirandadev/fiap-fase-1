# Oficina: Tech Challenge Fase 2

Backend para gestão de ordens de serviço (OS) de uma oficina mecânica: clientes, veículos, serviços, estoque de peças, orçamento, aprovação e acompanhamento da OS.

## Objetivos desta fase

Com o aumento da demanda e a expansão para novas unidades, a Fase 2 evolui o MVP da Fase 1 para ter qualidade, resiliência e escalabilidade:

| Objetivo | Como foi atendido |
| --- | --- |
| Reduzir riscos operacionais com infraestrutura escalável | API stateless em Kubernetes com 2 a 6 réplicas, probes de saúde, rolling update sem indisponibilidade e encerramento gracioso |
| Automatizar provisionamento e deploy | Terraform cria o cluster Kubernetes, o metrics-server e o PostgreSQL; a pipeline do GitHub Actions faz build, testes, imagem, provisionamento, migração, deploy e smoke test |
| Melhorar qualidade e organização do código | Clean Architecture/DDD, Clean Code, 260 testes automatizados com cobertura mínima de 90% por arquivo e Quality Gate do SonarQube |
| Suportar picos de OS com escalabilidade dinâmica | HorizontalPodAutoscaler por CPU e memória, índice para a fila de OS e teste de carga com k6 |

### Requisitos da fase e onde estão

| Requisito | Implementação |
| --- | --- |
| Abertura de OS com dados do cliente, veículo, serviços e peças | `POST /api/v1/work-orders` aceita `customer` e `vehicle` completos; cliente (CPF/CNPJ) e veículo (placa) são reaproveitados ou criados na mesma transação. Retorna `id` e `trackingCode` |
| Consulta de status da OS | `GET /api/v1/work-orders/{id}/status` e `GET /api/v1/public/work-orders/{trackingCode}/status`, com `status` e `statusDescription` (Recebida, Em diagnóstico, Aguardando aprovação, Em execução, Finalizada, Entregue) |
| Aprovação de orçamento por notificação externa | `POST /api/v1/webhooks/quote-decisions`, autenticado pelo header `X-Webhook-Token` (token em Secret) |
| Listagem ordenada e sem OS encerradas | `GET /api/v1/work-orders`: Em execução > Aguardando aprovação > Diagnóstico > Recebida, mais antigas primeiro; Finalizadas e Entregues saem da fila sem exclusão física (continuam acessíveis por ID ou por `?status=`) |
| Atualização de status por e-mail | Cada mudança de status confirmada envia e-mail ao cliente via SMTP (Mailpit no ambiente local) |
| Exclusão lógica | `DELETE` de cliente ou veículo marca `deleted_at` também nas OS relacionadas; nada é apagado do banco e o CPF ou a placa podem ser cadastrados novamente ([política](docs/ddd/exclusoes.md)) |
| Clean Code, Clean Architecture e testes | Camadas `domain`, `application`, `infrastructure` e `presentation`; casos de uso com portas; testes unitários, de contrato e de integração com PostgreSQL |
| Docker | [`Dockerfile`](Dockerfile) multiestágio e não root; [`docker-compose.yml`](docker-compose.yml) com API, migração, PostgreSQL e Mailpit |
| Kubernetes | [`k8s/`](k8s): Deployment, Service, ConfigMap, Secret, HPA, Job de migração e Mailpit |
| Terraform | [`infra/`](infra): cluster kind, metrics-server, namespace e PostgreSQL (Secret, Service e StatefulSet com volume) |
| CI/CD | [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml): build, testes, imagem Docker, deploy do banco e dos manifestos no cluster |

## Arquitetura

### Componentes da aplicação

O sistema é um monólito modular com DDD e Clean Architecture. As dependências apontam para dentro: rotas chamam casos de uso, que dependem do domínio e de portas (interfaces); adaptadores de infraestrutura implementam as portas.

```mermaid
flowchart LR
  subgraph presentation["presentation (Elysia)"]
    routes["Rotas REST + OpenAPI\n/api/v1/*"]
    webhook["Webhook de orçamento\nX-Webhook-Token"]
  end
  subgraph application["application"]
    usecases["Casos de uso\n(abrir OS, status, decidir orçamento...)"]
    ports["Portas: repositórios, UnitOfWork,\nWorkOrderQueries, Mailer"]
    dispatcher["EventDispatchingUnitOfWork\n(eventos após commit)"]
    notify["NotifyCustomerOnStatusChange"]
  end
  subgraph domain["domain"]
    aggregates["Agregados e VOs\nWorkOrder, Customer, Vehicle, Part..."]
    events["Eventos de domínio"]
  end
  subgraph infrastructure["infrastructure"]
    pg["Repositórios PostgreSQL\n+ PgUnitOfWork"]
    smtp["SmtpMailer (nodemailer)"]
    mem["Adaptadores em memória (testes)"]
  end
  routes --> usecases
  webhook --> usecases
  usecases --> aggregates
  usecases --> ports
  aggregates --> events
  dispatcher --> notify --> ports
  pg -. implementa .-> ports
  smtp -. implementa .-> ports
  mem -. implementa .-> ports
  pg --> db[(PostgreSQL)]
  smtp --> mail[[SMTP / Mailpit]]
```

- `src/domain/`: entidades, objetos de valor, invariantes, transições de status, prioridade da fila e interfaces de repositório.
- `src/application/`: um caso de uso por ação, portas (`UnitOfWork`, `WorkOrderQueries`, `Mailer`) e o decorador `EventDispatchingUnitOfWork`, que entrega os eventos de domínio aos handlers somente depois do commit. O handler `NotifyCustomerOnStatusChange` transforma eventos de mudança de status em e-mails; uma falha de envio é registrada no log e não desfaz a operação.
- `src/infrastructure/`: PostgreSQL (repositórios, consultas, migrações com lock consultivo), SMTP e adaptadores em memória.
- `src/presentation/`: rotas Elysia, validação de entrada, tratamento de erros e documentação OpenAPI.
- `src/composition.ts` e `src/production-composition.ts`: montagem dos casos de uso com os adaptadores.

### Infraestrutura provisionada

```mermaid
flowchart TB
  dev["Desenvolvedor / avaliador\nlocalhost:30080 (API)\nlocalhost:30025 (Mailpit)"]
  ext["Sistema externo de aprovação"]
  subgraph tf["Terraform (infra/)"]
    subgraph kind["Cluster Kubernetes kind 'oficina' (control-plane + worker)"]
      subgraph ks["namespace kube-system"]
        ms["metrics-server (Helm)"]
      end
      subgraph ns["namespace oficina"]
        svc["Service oficina-api\nNodePort 30080"]
        hpa["HPA oficina-api\n2-6 réplicas\nCPU 60% / memória 80%"]
        deploy["Deployment oficina-api\nprobes, rolling update, non-root"]
        job["Job oficina-db-migrate\nmigrações + seed"]
        cm["ConfigMap oficina-api-config"]
        sec["Secret oficina-api-secrets\nJWT, admin, token do webhook, SMTP"]
        mp["Deployment/Service mailpit\nSMTP 1025, UI 30025"]
        pgsvc["Service postgres"]
        pgss["StatefulSet postgres\nPVC 1Gi"]
        pgsec["Secret postgres-credentials"]
      end
    end
  end
  dev --> svc
  ext -- "POST /webhooks/quote-decisions" --> svc
  svc --> deploy
  hpa -. escala .-> deploy
  ms -. métricas .-> hpa
  cm & sec & pgsec --> deploy
  cm & sec & pgsec --> job
  deploy --> pgsvc --> pgss
  job --> pgsvc
  deploy -- SMTP --> mp
  dev --> mp
```

| Recurso | Criado por | Função |
| --- | --- | --- |
| Cluster kind `oficina` (1 control-plane + 1 worker) | Terraform | Cluster Kubernetes local com as portas 30080 e 30025 publicadas em `127.0.0.1` |
| `metrics-server` (Helm, `kube-system`) | Terraform | Métricas de CPU/memória para o HPA |
| Namespace `oficina` | Terraform | Isola aplicação e banco |
| Secret `postgres-credentials`, Service `postgres`, StatefulSet `postgres` + PVC | Terraform | Banco de dados PostgreSQL 17 com volume persistente e senha aleatória |
| ConfigMap `oficina-api-config` e Secret `oficina-api-secrets` | `k8s/` | Configuração e variáveis sensíveis (JWT, senha do admin, token do webhook, credenciais SMTP) |
| Job `oficina-db-migrate` | `k8s/` | Aplica migrações (serializadas por `pg_advisory_xact_lock`) e o seed idempotente antes do rollout |
| Deployment, Service e HPA `oficina-api` | `k8s/` | API com probes `/health` (prontidão) e `/health/live` (liveness), 100m/192Mi de requests e escala de 2 a 6 réplicas |
| Deployment/Service `mailpit` | `k8s/` | Servidor SMTP de demonstração e caixa de entrada web |

### Fluxo de deploy

```mermaid
flowchart LR
  push["push / PR na main\nou execução manual"] --> build["Build da aplicação\ntypecheck + bun build\n+ kustomize"]
  push --> tests["Testes e cobertura\nPostgreSQL 17, >= 90% por arquivo"]
  tests --> sonar["SonarQube"] --> gate["Quality Gate"]
  build & tests --> image["Imagem Docker\n(push no GHCR na main)"]
  gate & image --> tf["terraform apply\ncluster + metrics-server + PostgreSQL"]
  tf --> secret["Secret com valores aleatórios"]
  secret --> migrate["Job de migração e seed"]
  migrate --> apply["kubectl apply\nConfigMap, Secret, Deployment,\nService, HPA, Mailpit"]
  apply --> smoke["Smoke test das APIs\n+ e-mails no Mailpit"]
  smoke --> load["Teste de carga + HPA\n(opcional)"]
  load --> destroy["terraform destroy\n(ambiente efêmero)"]
```

A pipeline não precisa de secrets externos nem de conta em nuvem: o Terraform cria um cluster kind efêmero no próprio runner, valida o deploy completo e o destrói ao final. Em pushes na `main`, a imagem também é publicada em `ghcr.io/<owner>/<repo>`. Detalhes em [docs/testing/ci.md](docs/testing/ci.md).

## APIs

A documentação interativa (Scalar/OpenAPI) fica em `/openapi` e o JSON em `/openapi/json`. A coleção completa do Insomnia está em [`docs/insomnia/oficina-insomnia.json`](docs/insomnia/oficina-insomnia.json), com os ambientes `Local` (`http://localhost:3000`) e `Kubernetes (kind)` (`http://localhost:30080`).

| Método e rota | Autenticação | Descrição |
| --- | --- | --- |
| `POST /api/v1/auth/login` | — | Retorna o JWT do administrador |
| `POST /api/v1/work-orders` | JWT | **Abre OS** com `customer`, `vehicle`, `complaint` e `items` (ou IDs de cadastros existentes). Retorna `id`, `trackingCode`, `status` e total do orçamento |
| `GET /api/v1/work-orders` | JWT | **Fila ativa**: Em execução > Aguardando aprovação > Diagnóstico > Recebida, mais antigas primeiro, sem Finalizadas/Entregues. `?status=` filtra qualquer status; `limit`/`offset` paginam |
| `GET /api/v1/work-orders/{id}/status` | JWT | **Status atual** da OS |
| `GET /api/v1/public/work-orders/{trackingCode}/status` | — | Status atual para o cliente, sem dados pessoais |
| `POST /api/v1/work-orders/{id}/status` | JWT | Avança a OS (diagnóstico, orçamento, finalização, entrega) e dispara o e-mail |
| `POST /api/v1/webhooks/quote-decisions` | `X-Webhook-Token` | **Notificação externa** de aprovação ou recusa: `{ trackingCode, approved, quoteVersion, reason?, source? }` |
| `POST /api/v1/public/work-orders/{trackingCode}/decision` | — | Decisão do cliente pelo código público (Fase 1) |
| `GET /api/v1/work-orders/{id}`, `/history` | JWT | Detalhe e histórico da OS |
| `GET /health`, `GET /health/live` | — | Prontidão (API + banco) e liveness |

Exemplo de abertura de OS:

```json
POST /api/v1/work-orders
{
  "customer": { "name": "Marina Souza", "document": "52998224725", "email": "marina@example.test" },
  "vehicle": { "plate": "ABC1D23", "brand": "Honda", "model": "Civic", "year": 2022 },
  "complaint": "Revisão e troca de óleo",
  "items": [ { "type": "SERVICE", "id": 1, "quantity": 1 }, { "type": "PART", "id": 1, "quantity": 4 } ]
}
```

O cliente recebe um e-mail a cada mudança de status (Recebida, Em diagnóstico, Aguardando aprovação com valor e instruções de aprovação, Em execução, Finalizada e Entregue). Sem `SMTP_HOST`, a API só registra o envio no log.

## Execução local com Docker Compose

Pré-requisito: Docker com Compose v2. Não é preciso instalar Bun nem criar `.env`:

```bash
docker compose up --build
```

O serviço `migrate` aplica as migrações e o seed antes da API subir. Endereços (somente loopback):

- API: `http://localhost:3000` (OpenAPI em `/openapi`)
- Caixa de e-mails (Mailpit): `http://localhost:8025`
- PostgreSQL: `localhost:5432` (altere `POSTGRES_HOST_PORT` no `.env` se a porta estiver ocupada)

Credenciais fictícias: `admin@oficina.local` / `TroqueEstaSenha123!`; token do webhook: `local-demo-webhook-token-123456`. O seed inclui a cliente Marina Souza, o Honda Civic ABC1D23, serviços e peças. Para encerrar: `docker compose down` (ou `down -v` para apagar os dados).

No Linux com Docker Engine, se aparecer `permission denied` para `/var/run/docker.sock`, use `sudo` ou adicione o usuário ao grupo `docker`.

Para executar a API fora do container (Bun 1.3+):

```bash
cp .env.example .env
docker compose up -d db mailpit
bun install
bun run db:setup
bun run dev
```

## Provisionamento da infraestrutura com Terraform

Pré-requisitos: Docker, [Terraform](https://developer.hashicorp.com/terraform/install) 1.6+ e kubectl. Os recursos criados estão na tabela de [infraestrutura provisionada](#infraestrutura-provisionada) e em [infra/README.md](infra/README.md).

```bash
terraform -chdir=infra init
terraform -chdir=infra apply
export KUBECONFIG="$(terraform -chdir=infra output -raw kubeconfig_path)"
kubectl get nodes
```

O `apply` cria o cluster, instala o metrics-server e sobe o PostgreSQL com uma senha aleatória guardada no Secret `postgres-credentials`. Para personalizar (nome do cluster, número de workers, versão do Kubernetes, senha do banco), copie `infra/terraform.tfvars.example` para `infra/terraform.tfvars`. Para remover tudo: `terraform -chdir=infra destroy`.

## Deploy no Kubernetes

Com o cluster criado pelo Terraform e o `KUBECONFIG` exportado:

```bash
BUILD_IMAGE=true ./scripts/k8s/deploy.sh
./scripts/k8s/smoke-test.sh
```

O [`deploy.sh`](scripts/k8s/deploy.sh) constrói a imagem, importa-a nos nós do kind (sem registry e sem o CLI do kind), aplica ConfigMap e Secret, executa o Job de migração e só então aplica Deployment, Service, HPA e Mailpit, aguardando o rollout. O [`smoke-test.sh`](scripts/k8s/smoke-test.sh) abre uma OS, aprova o orçamento pelo webhook, confere o status, a fila e os e-mails.

- API: `http://localhost:30080` (OpenAPI em `/openapi`)
- Mailpit: `http://localhost:30025`

Também é possível aplicar os manifestos diretamente com `kubectl apply -k k8s` depois de importar a imagem `oficina-api:local` no cluster; como Jobs são imutáveis, remova `job/oficina-db-migrate` antes de reaplicar com outra imagem. Em um cluster real, gere o Secret fora do Git (o arquivo versionado tem apenas valores fictícios de avaliação, como o Compose).

### Escalabilidade automática

```bash
kubectl apply -k k8s/load-test
kubectl -n oficina get hpa oficina-api -w
```

O Job k6 simula um pico de abertura de OS (até 40 usuários virtuais por cerca de 4 minutos): cada iteração abre uma OS com cliente e veículo novos, consulta o status e lista a fila. Em execução local de referência, o HPA subiu de 2 para 4 e depois 6 réplicas quando a CPU chegou a 319% do request; o teste abriu 14.852 OS em 44.558 requisições, sem falhas e com p95 de 474 ms. Depois da carga, o HPA reduz as réplicas após a janela de estabilização de 60 s. Para repetir: `kubectl -n oficina delete job oficina-load-test` e aplique novamente.

## Testes e qualidade

```bash
# Sem banco:
bun run test:unit
bun run test:controllers
bun run test:memory
bun run typecheck
bun run mocks:check

# Suíte completa com PostgreSQL isolado e cobertura:
docker compose -p oficina-tests --profile test run --build --rm test-runner
docker compose -p oficina-tests --profile test down
```

A pipeline exige cobertura de **90% em linhas e funções por arquivo medido**, nenhum teste pulado e o Quality Gate do SonarQube. Os testes de contrato (`tests/support/repository-contract.ts`) rodam contra os adaptadores em memória e contra o PostgreSQL real, incluindo a ordenação da fila. Veja a [matriz de testes](docs/testing/README.md), a [pipeline](docs/testing/ci.md), os [mocks e fábricas](docs/testing/mocks.md), o [relatório de vulnerabilidades](docs/security/vulnerability-report.pdf) e a [auditoria de dependências](docs/security/dependency-audit.md). Para rodar o SonarQube localmente, use o perfil `sonar` do Compose (`docker compose --profile sonar up -d sonarqube`, depois `bun run test:sonar` e `bun run sonar:scan` com `SONAR_TOKEN` no `.env`).

## Estrutura

```text
src/domain/                    entidades, VOs, status e prioridade da fila, interfaces de repositório
src/application/use-cases/     um caso de uso por ação
src/application/               portas (UnitOfWork, consultas, Mailer), despacho de eventos e e-mail de status
src/infrastructure/database/   conexão, Unit of Work, migrações e seed
src/infrastructure/repositories/  adaptadores PostgreSQL
src/infrastructure/email/      SMTP (nodemailer) e log
src/infrastructure/in-memory/  adaptadores em memória para testes
src/presentation/              app Elysia, rotas e validação
migrations/                    SQL versionado
k8s/                           manifestos Kubernetes (kustomize) e teste de carga
infra/                         Terraform: cluster, metrics-server e PostgreSQL
scripts/k8s/                   deploy e smoke test no cluster
.github/workflows/             pipeline CI/CD e auditoria de dependências
docs/                          DDD, Event Storming, testes, segurança, coleção Insomnia e entrega
```

## Documentação de domínio (Fase 1)

Com a API em execução, o Event Storming fica em `/event-storming/` (também em `docs/ddd/event-storming/index.html`). Consulte a [documentação DDD](docs/ddd/README.md), o [modelo tático](docs/ddd/modelo-tatico.md), as [decisões](docs/ddd/decisoes.md), a [política de exclusões](docs/ddd/exclusoes.md) e o [quadro no Miro](https://miro.com/app/board/uXjVEXyyV68=/?share_link_id=376913126076). A apresentação da entrega da Fase 1 está no [YouTube](https://www.youtube.com/watch?v=16zfOA1YGyU).

## Vídeo de demonstração

<!-- Substitua pelo link do YouTube/Vimeo (público ou não listado, até 15 minutos). -->
**Link do vídeo:** _a publicar_

O vídeo demonstra o deploy da aplicação, a execução do CI/CD, o consumo das APIs e a escalabilidade automática. O roteiro e a lista do que falta antes da entrega estão em [docs/entrega/checklist-entrega-fase2.md](docs/entrega/checklist-entrega-fase2.md).

## Limitações conhecidas

- O cluster é local (kind); o mesmo conjunto de manifestos pode ser aplicado em um cluster gerenciado, trocando o Terraform do cluster e usando um registry (a pipeline já publica no GHCR).
- O PostgreSQL roda com uma réplica no cluster; alta disponibilidade do banco exigiria um serviço gerenciado ou um operador.
- Os e-mails são enviados depois do commit, de forma síncrona e sem fila de reenvio; uma falha de SMTP é registrada no log sem afetar a OS.
- Registros excluídos logicamente continuam no banco, inclusive dados pessoais; não há rota para restaurá-los nem rotina de anonimização.
- A recusa do orçamento é registrada, mas a OS continua em "Aguardando aprovação" até uma nova decisão, pois o desafio não define um estado de recusa.
