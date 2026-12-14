-- Exclusão lógica: a aplicação marca deleted_at em clientes, veículos e OS em vez de apagar linhas.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE name = '0006_soft_delete') THEN
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
    ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

    -- CPF/CNPJ e placa são únicos apenas entre registros ativos, para permitir novo cadastro.
    ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_document_key;
    CREATE UNIQUE INDEX IF NOT EXISTS customers_document_active_key ON customers (document) WHERE deleted_at IS NULL;
    ALTER TABLE vehicles DROP CONSTRAINT IF EXISTS vehicles_plate_key;
    CREATE UNIQUE INDEX IF NOT EXISTS vehicles_plate_active_key ON vehicles (plate) WHERE deleted_at IS NULL;

    -- Um DELETE físico de cliente ou veículo com dependentes passa a ser recusado pelo banco.
    ALTER TABLE vehicles DROP CONSTRAINT vehicles_customer_id_fkey;
    ALTER TABLE vehicles ADD CONSTRAINT vehicles_customer_id_fkey
      FOREIGN KEY (customer_id) REFERENCES customers(id);
    ALTER TABLE work_orders DROP CONSTRAINT work_orders_customer_id_fkey;
    ALTER TABLE work_orders ADD CONSTRAINT work_orders_customer_id_fkey
      FOREIGN KEY (customer_id) REFERENCES customers(id);
    ALTER TABLE work_orders DROP CONSTRAINT work_orders_vehicle_id_fkey;
    ALTER TABLE work_orders ADD CONSTRAINT work_orders_vehicle_id_fkey
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id);

    INSERT INTO schema_migrations (name) VALUES ('0006_soft_delete');
  END IF;
END $$;
