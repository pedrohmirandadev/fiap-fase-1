import { describe, expect, it } from 'bun:test';
import { activeStatusPriority, canTransition, isActiveStatus, listingPriority, workOrderStatusDescription, WorkOrderStatus as Status } from './status';

describe('Situações da OS', () => {
  it('descreve todas as situações em português', () => {
    expect(workOrderStatusDescription).toEqual({
      RECEIVED: 'Recebida', DIAGNOSIS: 'Em diagnóstico', AWAITING_APPROVAL: 'Aguardando aprovação',
      IN_PROGRESS: 'Em execução', FINISHED: 'Finalizada', DELIVERED: 'Entregue'
    });
    expect(Object.isFrozen(workOrderStatusDescription)).toBe(true);
  });

  it('ordena a fila: em execução, aguardando aprovação, diagnóstico e recebida', () => {
    expect(activeStatusPriority).toEqual([Status.InProgress, Status.AwaitingApproval, Status.Diagnosis, Status.Received]);
    expect(Object.isFrozen(activeStatusPriority)).toBe(true);
    const shuffled = [Status.Delivered, Status.Received, Status.InProgress, Status.Diagnosis, Status.Finished, Status.AwaitingApproval];
    expect(shuffled.filter(isActiveStatus).sort((a, b) => listingPriority(a) - listingPriority(b))).toEqual([...activeStatusPriority]);
  });

  it.each([Status.Finished, Status.Delivered])('%s fica fora da fila ativa e depois de todas as demais', status => {
    expect(isActiveStatus(status)).toBe(false);
    for (const active of activeStatusPriority) expect(listingPriority(status)).toBeGreaterThan(listingPriority(active));
  });

  it('não permite sair de entregue nem pular etapas', () => {
    for (const status of Object.values(Status)) {
      expect(canTransition(Status.Delivered, status)).toBe(false);
      if (status !== Status.Diagnosis) expect(canTransition(Status.Received, status)).toBe(false);
    }
  });
});
