import { Elysia, t } from 'elysia';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { UseCases } from '../../composition';
import { positiveInteger } from '../request-schemas';

export const WEBHOOK_TOKEN_HEADER = 'x-webhook-token';
export const MIN_WEBHOOK_TOKEN_LENGTH = 16;

const digest = (value: string) => createHash('sha256').update(value).digest();
/** Compara resumos de mesmo tamanho para não revelar o token pelo tempo de resposta. */
const sameToken = (received: string | undefined, expected: string) => received !== undefined && timingSafeEqual(digest(received), digest(expected));

/**
 * Recebe notificações externas (gateway de aprovação, WhatsApp, e-mail etc.) com a decisão do cliente.
 * O emissor se autentica com o token compartilhado guardado em Secret.
 */
export const createQuoteWebhookRoutes = (useCases: UseCases, webhookToken?: string) => new Elysia()
  .post('/webhooks/quote-decisions', async ({ body }) => {
    const result = await useCases.workOrders.decide.execute(body.trackingCode, body.approved, body.quoteVersion, body.reason);
    return { received: true, trackingCode: body.trackingCode, ...result };
  }, {
    beforeHandle({ headers, set }) {
      if (!webhookToken) { set.status = 503; return { error: 'Webhook de orçamento não configurado' }; }
      if (!sameToken(headers[WEBHOOK_TOKEN_HEADER], webhookToken)) { set.status = 401; return { error: 'Token do webhook inválido' }; }
    },
    body: t.Object({
      trackingCode: t.String({ minLength: 1, maxLength: 64 }), approved: t.Boolean(), quoteVersion: positiveInteger,
      reason: t.Optional(t.String({ maxLength: 500 })), source: t.Optional(t.String({ maxLength: 60 }))
    }),
    detail: { summary: 'Recebe notificação externa de aprovação ou recusa do orçamento (header X-Webhook-Token)' }
  });
