-- Leave: types and rules, public holidays, requests, and the ledger the balances are summed from.

CREATE TABLE leave_types (
  id uuid PRIMARY KEY,
  -- Set on the delivered types (`fr:paid`), so adding the defaults twice changes nothing.
  code text UNIQUE,
  name text NOT NULL,
  unit text NOT NULL CHECK (unit IN ('day', 'half-day')),
  counting text NOT NULL CHECK (counting IN ('mon-fri', 'mon-sat')),
  requires_proof boolean NOT NULL DEFAULT false,
  keeps_balance boolean NOT NULL DEFAULT true,
  rule_set text NOT NULL DEFAULT 'generic' CHECK (rule_set IN ('fr', 'generic')),
  accrual_rules jsonb NOT NULL DEFAULT '[]'
);

CREATE TABLE holidays (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  date date NOT NULL,
  name text NOT NULL,
  source text NOT NULL CHECK (source IN ('import', 'manual')),
  UNIQUE (site_id, date)
);

CREATE TABLE leave_requests (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES employees (id),
  leave_type_id uuid NOT NULL REFERENCES leave_types (id),
  start_date date NOT NULL,
  end_date date NOT NULL,
  half_day_start boolean NOT NULL DEFAULT false,
  half_day_end boolean NOT NULL DEFAULT false,
  days numeric NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'refused', 'cancelled', 'correction_pending')),
  comment text,
  proof_file_urn text,
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  -- The new dates asked for by the person once the leave has started.
  correction jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leave_requests_employee ON leave_requests (employee_id, start_date);

-- The ledger. A balance is the sum of the movements of one leave year; `key` makes accruals idempotent.
CREATE TABLE balance_movements (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  leave_type_id uuid NOT NULL REFERENCES leave_types (id),
  period_start date NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  days numeric NOT NULL,
  reason text NOT NULL CHECK (reason IN ('accrual', 'taken', 'cancelled', 'adjustment', 'carry-over', 'expiry')),
  leave_request_id uuid REFERENCES leave_requests (id),
  note text,
  by_user text,
  key text,
  UNIQUE (employee_id, leave_type_id, key)
);
CREATE INDEX balance_movements_lookup ON balance_movements (employee_id, leave_type_id, period_start);
