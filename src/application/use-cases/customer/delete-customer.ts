import type { UnitOfWork } from '../../unit-of-work';
import { ApplicationError, ErrorKind } from '../../errors';
export class DeleteCustomer {
  constructor(private readonly unitOfWork: UnitOfWork) {}
  execute(id: number) {
    return this.unitOfWork.run(async context => {
      if (!(await context.customers.delete(id))) throw new ApplicationError(ErrorKind.NotFound, 'Cliente não encontrado');
      return { deleted: true };
    });
  }
}
