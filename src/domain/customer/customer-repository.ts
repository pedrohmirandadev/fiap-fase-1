import type { Customer } from './customer';
export interface CustomerRepository {
  findById(id: number): Promise<Customer | undefined>;
  findByDocument(document: string): Promise<Customer | undefined>;
  findAll(limit: number, offset: number): Promise<Customer[]>;
  save(customer: Customer): Promise<Customer>;
  /** Exclusão lógica do cliente, de seus veículos e de suas OS: deixam de ser lidos, mas continuam gravados. */
  delete(id: number): Promise<boolean>;
}
