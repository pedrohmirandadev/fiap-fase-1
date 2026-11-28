export enum WorkOrderStatus {
  Received = 'RECEIVED',
  Diagnosis = 'DIAGNOSIS',
  AwaitingApproval = 'AWAITING_APPROVAL',
  InProgress = 'IN_PROGRESS',
  Finished = 'FINISHED',
  Delivered = 'DELIVERED'
}

const allowedTransitions: Record<WorkOrderStatus, readonly WorkOrderStatus[]> = {
  [WorkOrderStatus.Received]: [WorkOrderStatus.Diagnosis],
  [WorkOrderStatus.Diagnosis]: [WorkOrderStatus.AwaitingApproval],
  [WorkOrderStatus.AwaitingApproval]: [WorkOrderStatus.InProgress],
  [WorkOrderStatus.InProgress]: [WorkOrderStatus.Finished, WorkOrderStatus.AwaitingApproval],
  [WorkOrderStatus.Finished]: [WorkOrderStatus.Delivered],
  [WorkOrderStatus.Delivered]: []
};

/** Descrição exibida ao cliente para cada situação da OS. */
export const workOrderStatusDescription: Readonly<Record<WorkOrderStatus, string>> = Object.freeze({
  [WorkOrderStatus.Received]: 'Recebida',
  [WorkOrderStatus.Diagnosis]: 'Em diagnóstico',
  [WorkOrderStatus.AwaitingApproval]: 'Aguardando aprovação',
  [WorkOrderStatus.InProgress]: 'Em execução',
  [WorkOrderStatus.Finished]: 'Finalizada',
  [WorkOrderStatus.Delivered]: 'Entregue'
});

/**
 * Fila de atendimento: a primeira posição tem maior prioridade na listagem.
 * OS finalizadas e entregues ficam fora da fila, mas continuam gravadas.
 */
export const activeStatusPriority: readonly WorkOrderStatus[] = Object.freeze([
  WorkOrderStatus.InProgress,
  WorkOrderStatus.AwaitingApproval,
  WorkOrderStatus.Diagnosis,
  WorkOrderStatus.Received
]);

export function isActiveStatus(status: WorkOrderStatus): boolean {
  return activeStatusPriority.includes(status);
}

/** Posição na fila; valores menores aparecem primeiro e OS encerradas vão para o fim. */
export function listingPriority(status: WorkOrderStatus): number {
  const position = activeStatusPriority.indexOf(status);
  return position === -1 ? activeStatusPriority.length : position;
}

export function canTransition(from: WorkOrderStatus, to: WorkOrderStatus): boolean {
  return allowedTransitions[from]?.includes(to) ?? false;
}

export function assertTransition(from: WorkOrderStatus, to: WorkOrderStatus): void {
  if (!canTransition(from, to)) throw new Error(`Transição inválida: ${from} -> ${to}`);
}
