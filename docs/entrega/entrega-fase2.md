# Tech Challenge Fase 2: Oficina Mecânica

<!-- Modelo do PDF entregue no portal do aluno. Preencha os campos marcados e exporte para PDF. -->

## Grupo

| Nome | RM | Usuário GitHub |
| --- | --- | --- |
| _preencher_ | _preencher_ | _preencher_ |

## Repositório

https://github.com/pedrohmirandadev/fiap-fase-1

O repositório foi compartilhado com o usuário **soat-architecture**.

## Vídeo de demonstração

_Link do YouTube/Vimeo (até 15 minutos)_

O vídeo mostra o deploy da aplicação, a execução do CI/CD, o consumo das APIs e a escalabilidade automática.

## Desenho da arquitetura

_Inserir aqui a imagem exportada dos diagramas do README._

Recursos escolhidos:

- **Aplicação:** API Bun + TypeScript + Elysia em Clean Architecture/DDD; PostgreSQL 17; e-mail por SMTP (Mailpit na demonstração).
- **Contêineres:** Dockerfile multiestágio, imagem de runtime não root; docker-compose com API, migração, banco e Mailpit.
- **Kubernetes (kind):** Deployment da API com probes e rolling update, Service NodePort, ConfigMap, Secret, HPA (2 a 6 réplicas por CPU e memória), Job de migração e Mailpit.
- **Terraform:** cluster kind, metrics-server (Helm), namespace e PostgreSQL (Secret, Service e StatefulSet com volume persistente).
- **CI/CD (GitHub Actions):** build, testes com cobertura mínima de 90%, SonarQube, imagem Docker publicada no GHCR, provisionamento com Terraform, migração do banco, aplicação dos manifestos e smoke test.
