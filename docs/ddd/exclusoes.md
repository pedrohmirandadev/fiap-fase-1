# Exclusões e relações entre entidades

## Política implementada

A aplicação não apaga linhas do banco. Clientes, veículos e OS usam exclusão lógica (`deleted_at`); serviços e peças usam desativação (`active = false`).

| Operação / relacionamento | Comportamento |
| --- | --- |
| `DELETE /api/v1/customers/{id}` | Marca como excluídos o cliente, todos os seus veículos e suas OS. |
| `DELETE /api/v1/vehicles/{id}` | Marca como excluídos o veículo e suas OS; mantém o cliente e seus outros veículos. |
| OS → itens, decisões e histórico de status | Continuam gravados, sem alteração. |
| OS → movimentos de estoque | Continuam gravados e vinculados à OS. |
| `DELETE /api/v1/services/{id}` | Desativa o serviço. Itens das OS existentes mantêm seus snapshots de descrição e preço. |
| `DELETE /api/v1/parts/{id}` | Desativa a peça. Preserva itens das OS, saldo e movimentos de estoque. |
| Eventos de domínio já registrados | Preservados como auditoria; não possuem FK para a raiz. |

Para quem usa a API, um registro excluído não existe:

- Consultas, listagens, fila, acompanhamento público, histórico e métrica ignoram registros excluídos.
- Buscar, alterar ou excluir de novo retorna 404. Isso inclui mudar o status ou decidir o orçamento de uma OS excluída.
- CPF/CNPJ e placa são únicos apenas entre registros ativos. Um novo cadastro com o mesmo documento recebe outro ID e não herda veículos nem OS.

A exclusão não devolve ao estoque as peças já consumidas. Excluir uma OS isoladamente não é uma operação da API. Workshop e AdminUser também não têm exclusão.

## Atomicidade e concorrência

`DeleteCustomer` e `DeleteVehicle` executam `repository.delete(id)` dentro do `UnitOfWork`. Se qualquer etapa falhar, nada é marcado.

No PostgreSQL, cada tabela recebe um `UPDATE` próprio, na ordem cliente → veículos → OS. Cadastrar um veículo ou abrir uma OS trava o cliente e o veículo ativos (`FOR SHARE`) no mesmo comando que insere. Com isso, duas operações simultâneas têm sempre um destes resultados:

- a OS é confirmada primeiro, e a exclusão a alcança;
- a exclusão é confirmada primeiro, e a abertura da OS retorna 409.

O adaptador em memória move os registros para `state.deleted` (`soft-deletion.ts`). As leituras usam somente os registros ativos, e o rollback restaura os dois conjuntos.

## Migração

`0006_soft_delete.sql` cria as colunas `deleted_at`, troca as restrições de unicidade por índices únicos parciais (`WHERE deleted_at IS NULL`) e remove o `ON DELETE CASCADE` de clientes e veículos criado em `0004_cascade_deletions.sql`. Um `DELETE` físico de cliente ou veículo com dependentes passa a ser recusado pelo banco (`23503`). A migração não altera dados e pode ser reaplicada.

O seed cria outra vez o cliente de demonstração se ele tiver sido excluído, com um novo ID.

## Limites

- Não há rota para restaurar ou listar registros excluídos.
- Os dados pessoais continuam gravados depois da exclusão. Atender a um pedido de eliminação de dados (LGPD) exige um processo próprio de anonimização, que o projeto não implementa.

## Verificação

```bash
bun run test:memory
bun run test:integration
```

O segundo comando exige `DATABASE_URL`. O contrato em `tests/support/soft-deletion-contract.ts` roda nos dois adaptadores. `tests/soft-deletion.integration.test.ts` acrescenta, no PostgreSQL, a preservação das linhas filhas, a recusa do `DELETE` físico, a migração de um banco com dados e a concorrência entre transações reais.
