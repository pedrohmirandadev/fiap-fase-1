-- Suporta a fila de OS ativas ordenada por status e data de abertura em horários de pico.
CREATE INDEX IF NOT EXISTS work_orders_status_opened_at_idx ON work_orders (status, opened_at, id);
