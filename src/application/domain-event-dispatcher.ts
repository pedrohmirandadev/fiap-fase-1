import type { DomainEvent } from '../domain/shared/domain-event';
import type { DomainEventStore } from './domain-event-store';
import type { RepositoryContext, UnitOfWork } from './unit-of-work';

export interface DomainEventHandler {
  handle(events: readonly DomainEvent[]): Promise<void>;
}

export type DispatchErrorReporter = (error: unknown) => void;

const reportToConsole: DispatchErrorReporter = error => console.error('Falha ao processar eventos de domínio', error);

/**
 * Decorador da Unit of Work: grava os eventos na transação e só os entrega aos handlers
 * depois do commit. Uma falha de notificação não desfaz a mudança já confirmada.
 */
export class EventDispatchingUnitOfWork implements UnitOfWork {
  constructor(private readonly inner: UnitOfWork, private readonly handlers: readonly DomainEventHandler[],
    private readonly reportError: DispatchErrorReporter = reportToConsole) {}

  async run<T>(operation: (context: RepositoryContext) => Promise<T>): Promise<T> {
    const committed: DomainEvent[] = [];
    const result = await this.inner.run(async context => {
      const recorded: DomainEvent[] = [];
      const value = await operation({ ...context, events: recordingStore(context.events, recorded) });
      committed.push(...recorded);
      return value;
    });
    await this.dispatch(committed);
    return result;
  }

  private async dispatch(events: readonly DomainEvent[]): Promise<void> {
    if (!events.length) return;
    for (const handler of this.handlers) {
      try { await handler.handle(events); } catch (error) { this.reportError(error); }
    }
  }
}

function recordingStore(store: DomainEventStore, recorded: DomainEvent[]): DomainEventStore {
  return {
    async append(events) {
      await store.append(events);
      recorded.push(...events);
    }
  };
}
