import { WorkOrderStatus, workOrderStatusDescription } from '../domain/work-order/status';
import type { EmailMessage } from './mailer';

export interface WorkOrderStatusEmailData {
  readonly to: string;
  readonly customerName: string;
  readonly trackingCode: string;
  readonly status: WorkOrderStatus;
  readonly vehicle: string;
  readonly quoteTotalCents: number;
  readonly quoteVersion: number;
  readonly publicApiUrl: string;
}

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const htmlEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => htmlEntities[char]!);

/** Monta a mensagem enviada ao cliente quando a OS muda de situação. */
export function buildWorkOrderStatusEmail(data: WorkOrderStatusEmailData): EmailMessage {
  const description = workOrderStatusDescription[data.status];
  const trackingUrl = `${data.publicApiUrl.replace(/\/+$/, '')}/api/v1/public/work-orders/${encodeURIComponent(data.trackingCode)}`;
  const lines = [
    `Olá, ${data.customerName}.`,
    `A ordem de serviço do veículo ${data.vehicle} agora está: ${description}.`,
    ...(data.status === WorkOrderStatus.AwaitingApproval ? [
      `Orçamento (versão ${data.quoteVersion}): ${currency.format(data.quoteTotalCents / 100)}.`,
      `Para aprovar ou recusar, envie POST ${trackingUrl}/decision com {"approved": true|false, "quoteVersion": ${data.quoteVersion}}.`
    ] : []),
    `Acompanhe a OS em ${trackingUrl}`,
    `Código de acompanhamento: ${data.trackingCode}`
  ];
  return {
    to: data.to,
    subject: `OS ${data.trackingCode.slice(0, 8)}: ${description}`,
    text: lines.join('\n'),
    html: lines.map(line => `<p>${escapeHtml(line)}</p>`).join('')
  };
}
