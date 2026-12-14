import type { UnitOfWork } from '../../unit-of-work';
import { ApplicationError, ErrorKind } from '../../errors';
export class DeleteVehicle {
  constructor(private readonly unitOfWork: UnitOfWork) {}
  execute(id: number) {
    return this.unitOfWork.run(async context => {
      if (!(await context.vehicles.delete(id))) throw new ApplicationError(ErrorKind.NotFound, 'Veículo não encontrado');
      return { deleted: true };
    });
  }
}
