import { describe, expect, it, spyOn } from 'bun:test';
import { createUseCases } from '../src/composition';
import { createInMemoryEnvironment } from '../src/infrastructure/in-memory/context';
import { EventDispatchingUnitOfWork, type DomainEventHandler } from '../src/application/domain-event-dispatcher';
import { NotifyCustomerOnStatusChange } from '../src/application/use-cases/work-order/notify-customer-on-status-change';
import { buildWorkOrderStatusEmail } from '../src/application/work-order-status-email';
import type { EmailMessage, Mailer } from '../src/application/mailer';
import { AggregateType, DomainEvent, DomainEventName } from '../src/domain/shared/domain-event';
import { WorkOrderStatus as Status } from '../src/domain/work-order/status';
import { ItemKind } from '../src/domain/work-order/work-order-item';
import { Service } from '../src/domain/service/service';
import { SmtpMailer, type MailTransport } from '../src/infrastructure/email/smtp-mailer';
import { ConsoleMailer } from '../src/infrastructure/email/console-mailer';
import { createMailerFromEnv, DEFAULT_MAIL_FROM, smtpSettingsFromEnv } from '../src/infrastructure/email/mailer-from-env';
import { createMockEnvironment } from './mocks';

class CapturingMailer implements Mailer {
  readonly sent: EmailMessage[] = [];
  async send(message: EmailMessage) { this.sent.push(message); }
}

const event = (name: DomainEventName, aggregateId = 'codigo', aggregateType = AggregateType.WorkOrder) => new DomainEvent(name, aggregateType, aggregateId, {});

async function notifyingEnvironment() {
  const env = createInMemoryEnvironment();
  const mailer = new CapturingMailer();
  const unitOfWork = new EventDispatchingUnitOfWork(env.unitOfWork, [new NotifyCustomerOnStatusChange(env.repositories, mailer, 'http://api.test/')]);
  const cases = createUseCases(env.repositories, unitOfWork, env.workOrderQueries);
  const service = await env.repositories.services.save(Service.create({ name: 'Alinhamento', priceCents: 12000, estimatedMinutes: 60 }));
  const open = (email?: string) => cases.workOrders.create.execute({
    customer: { name: 'Marina Souza', document: '52998224725', ...(email ? { email } : {}) },
    vehicle: { plate: 'ABC1D23', brand: 'Honda', model: 'Civic', year: 2022 },
    complaint: 'Volante desalinhado', items: [{ type: ItemKind.Service, id: service.id!, quantity: 1 }]
  });
  return { env, mailer, cases, open };
}

describe('Notificação de status da OS por e-mail', () => {
  it('envia um e-mail ao cliente para cada mudança de status confirmada', async () => {
    const { mailer, cases, open } = await notifyingEnvironment();
    const order = await open('marina@example.test');
    await cases.workOrders.changeStatus.execute(order.id!, Status.Diagnosis);
    await cases.workOrders.changeStatus.execute(order.id!, Status.AwaitingApproval);
    await cases.workOrders.decide.execute(order.trackingCode, false, 1, 'Caro');
    await cases.workOrders.decide.execute(order.trackingCode, true, 1);
    await cases.workOrders.changeStatus.execute(order.id!, Status.Finished);
    await cases.workOrders.changeStatus.execute(order.id!, Status.Delivered);
    expect(mailer.sent.map(message => message.subject.split(': ')[1])).toEqual(['Recebida', 'Em diagnóstico', 'Aguardando aprovação', 'Em execução', 'Finalizada', 'Entregue']);
    expect(mailer.sent.every(message => message.to === 'marina@example.test')).toBe(true);
    const quote = mailer.sent[2]!;
    expect(quote.text).toContain('R$');
    expect(quote.text).toContain(`http://api.test/api/v1/public/work-orders/${order.trackingCode}/decision`);
    expect(quote.text).toContain('Honda Civic (ABC1D23)');
    expect(quote.html).toContain('<p>Olá, Marina Souza.</p>');
  });

  it('não envia e-mail quando o cliente não tem endereço nem quando a falha de envio ocorre depois do commit', async () => {
    const { mailer, open, env } = await notifyingEnvironment();
    await open();
    expect(mailer.sent).toEqual([]);
    const failing: Mailer = { send: async () => { throw new Error('SMTP indisponível'); } };
    const reported: unknown[] = [];
    const unitOfWork = new EventDispatchingUnitOfWork(env.unitOfWork, [new NotifyCustomerOnStatusChange(env.repositories, failing, 'http://api.test')], error => reported.push(error));
    const cases = createUseCases(env.repositories, unitOfWork, env.workOrderQueries);
    const order = await cases.workOrders.create.execute({ customer: { name: 'Marina Souza', document: '52998224725', email: 'marina@example.test' }, vehicle: { plate: 'ABC1D23', brand: 'Honda', model: 'Civic', year: 2022 }, complaint: 'Barulho', items: [{ type: ItemKind.Service, id: 1, quantity: 1 }] });
    expect(order.status).toBe(Status.Received);
    expect(reported).toEqual([expect.objectContaining({ message: 'SMTP indisponível' })]);
  });

  it('ignora eventos sem mudança de status, de outros agregados ou de OS inexistente', async () => {
    const e = createMockEnvironment(), mailer = new CapturingMailer();
    const handler = new NotifyCustomerOnStatusChange(e.repositories, mailer, 'http://api.test');
    e.repositories.workOrders.findByTrackingCode.mockResolvedValue(undefined);
    await handler.handle([event(DomainEventName.QuoteRejected), event(DomainEventName.StockReceived, '1', AggregateType.Part), event(DomainEventName.RepairFinished, 'inexistente')]);
    expect(e.repositories.workOrders.findByTrackingCode).toHaveBeenCalledTimes(1);
    e.repositories.workOrders.findByTrackingCode.mockResolvedValue(e.fixtures.workOrder);
    e.repositories.customers.findById.mockResolvedValue(e.fixtures.customer);
    e.repositories.vehicles.findById.mockResolvedValue(undefined);
    await handler.handle([event(DomainEventName.VehicleDelivered, e.fixtures.workOrder.trackingCode.value)]);
    expect(mailer.sent[0]!.text).toContain('veículo informado na abertura');
  });

  it('entrega eventos somente depois do commit e nunca em caso de rollback', async () => {
    const env = createInMemoryEnvironment();
    const delivered: DomainEvent[][] = [];
    const handler: DomainEventHandler = { handle: async events => { delivered.push([...events]); } };
    const unitOfWork = new EventDispatchingUnitOfWork(env.unitOfWork, [handler]);
    expect(await unitOfWork.run(async () => 'sem eventos')).toBe('sem eventos');
    await expect(unitOfWork.run(async context => { await context.events.append([event(DomainEventName.DiagnosisStarted)]); throw new Error('rollback'); })).rejects.toThrow('rollback');
    expect(delivered).toEqual([]);
    await unitOfWork.run(async context => context.events.append([event(DomainEventName.DiagnosisStarted)]));
    expect(delivered.map(batch => batch.map(item => item.name))).toEqual([[DomainEventName.DiagnosisStarted]]);
    const errorLog = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failing = new EventDispatchingUnitOfWork(env.unitOfWork, [{ handle: async () => { throw new Error('handler falhou'); } }, handler]);
      await failing.run(async context => context.events.append([event(DomainEventName.RepairFinished)]));
      expect(errorLog).toHaveBeenCalledWith('Falha ao processar eventos de domínio', expect.any(Error));
      expect(delivered).toHaveLength(2);
    } finally { errorLog.mockRestore(); }
  });

  it('formata o texto e escapa HTML com dados do cliente', () => {
    const message = buildWorkOrderStatusEmail({ to: 'a@example.test', customerName: '<Ana & "Bia">', trackingCode: 'abcdefgh12345678', status: Status.InProgress,
      vehicle: 'Fiat Uno (ABC1D23)', quoteTotalCents: 1, quoteVersion: 2, publicApiUrl: 'https://oficina.example///' });
    expect(message.subject).toBe('OS abcdefgh: Em execução');
    expect(message.text).not.toContain('Orçamento');
    expect(message.text).toContain('https://oficina.example/api/v1/public/work-orders/abcdefgh12345678');
    expect(message.html).toContain('&lt;Ana &amp; &quot;Bia&quot;&gt;');
  });
});

describe('Adaptadores de e-mail', () => {
  it('SMTP envia com o remetente configurado', async () => {
    const sent: unknown[] = [];
    const transport: MailTransport = { sendMail: async message => { sent.push(message); } };
    await new SmtpMailer(transport, 'Oficina <os@oficina.test>').send({ to: 'c@example.test', subject: 'S', text: 'T', html: '<p>T</p>' });
    expect(sent).toEqual([{ from: 'Oficina <os@oficina.test>', to: 'c@example.test', subject: 'S', text: 'T', html: '<p>T</p>' }]);
    expect(SmtpMailer.fromSettings({ host: 'mailpit', port: 1025, secure: false, from: DEFAULT_MAIL_FROM })).toBeInstanceOf(SmtpMailer);
    expect(SmtpMailer.fromSettings({ host: 'smtp.example.test', port: 465, secure: true, user: 'u', from: DEFAULT_MAIL_FROM })).toBeInstanceOf(SmtpMailer);
  });

  it('console registra destinatário e assunto sem o corpo', async () => {
    const lines: string[] = [];
    await new ConsoleMailer(line => lines.push(line)).send({ to: 'c@example.test', subject: 'Assunto', text: 'segredo', html: '' });
    expect(lines).toEqual(['[e-mail] para=c@example.test assunto="Assunto"']);
    const info = spyOn(console, 'info').mockImplementation(() => {});
    try { await new ConsoleMailer().send({ to: 'd@example.test', subject: 'X', text: '', html: '' }); expect(info).toHaveBeenCalled(); } finally { info.mockRestore(); }
  });

  it('lê SMTP do ambiente e usa o console quando não há servidor configurado', () => {
    expect(smtpSettingsFromEnv({})).toBeUndefined();
    expect(smtpSettingsFromEnv({ SMTP_HOST: '  ' })).toBeUndefined();
    expect(smtpSettingsFromEnv({ SMTP_HOST: 'mailpit', SMTP_PORT: '1025' })).toEqual({ host: 'mailpit', port: 1025, secure: false, from: DEFAULT_MAIL_FROM });
    expect(smtpSettingsFromEnv({ SMTP_HOST: 'smtp.example.test', SMTP_SECURE: 'true', SMTP_USER: 'u', SMTP_PASSWORD: 'p', MAIL_FROM: 'OS <os@x.test>' }))
      .toEqual({ host: 'smtp.example.test', port: 587, secure: true, user: 'u', password: 'p', from: 'OS <os@x.test>' });
    expect(smtpSettingsFromEnv({ SMTP_HOST: 'smtp.example.test', SMTP_USER: 'u' })).toMatchObject({ password: '' });
    expect(() => smtpSettingsFromEnv({ SMTP_HOST: 'mailpit', SMTP_PORT: 'abc' })).toThrow('SMTP_PORT');
    expect(createMailerFromEnv({})).toBeInstanceOf(ConsoleMailer);
    expect(createMailerFromEnv({ SMTP_HOST: 'mailpit', SMTP_PORT: '1025' })).toBeInstanceOf(SmtpMailer);
  });
});
