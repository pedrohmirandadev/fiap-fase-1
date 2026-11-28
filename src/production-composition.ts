import { createUseCases } from './composition';
import { EventDispatchingUnitOfWork } from './application/domain-event-dispatcher';
import { NotifyCustomerOnStatusChange } from './application/use-cases/work-order/notify-customer-on-status-change';
import { client } from './infrastructure/database/connection';
import { PgUnitOfWork, repositoryContext } from './infrastructure/database/pg-unit-of-work';
import { PgWorkOrderQueries } from './infrastructure/queries/work-order-queries';
import { createMailerFromEnv } from './infrastructure/email/mailer-from-env';

const repositories = repositoryContext(client);
const statusNotifications = new NotifyCustomerOnStatusChange(repositories, createMailerFromEnv(),
  process.env.PUBLIC_API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`);
const unitOfWork = new EventDispatchingUnitOfWork(new PgUnitOfWork(), [statusNotifications]);

export const useCases = createUseCases(repositories, unitOfWork, new PgWorkOrderQueries(client));
