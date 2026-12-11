-- Arrivals and departures: the tracking board, the checklists, what the other apps report.

CREATE TABLE lifecycle_steps (
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  phase text NOT NULL CHECK (phase IN ('arrival', 'departure')),
  app text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  reason text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, phase, app)
);

CREATE TABLE checklist_items (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  phase text NOT NULL CHECK (phase IN ('arrival', 'departure')),
  title text NOT NULL,
  assignee text NOT NULL CHECK (assignee IN ('manager', 'it', 'hr', 'employee', 'person')),
  assignee_id text,
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  done_at timestamptz,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('template', 'app', 'manual')),
  -- The app a departure line belongs to: the line is ticked when the app reports it done.
  app text,
  task_urn text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checklist_employee ON checklist_items (employee_id, phase);

CREATE TABLE secrets_to_renew (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  secret_urn text NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'to_renew' CHECK (status IN ('to_renew', 'renewed')),
  renewed_at timestamptz,
  UNIQUE (employee_id, secret_urn)
);

-- An immediate departure: shown in the To do list of the team, the admins and the director for a week.
CREATE TABLE notices (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  team_ids jsonb NOT NULL DEFAULT '[]',
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE imports (
  id uuid PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('csv', 'entra')),
  status text NOT NULL DEFAULT 'previewed' CHECK (status IN ('previewed', 'applied')),
  records jsonb NOT NULL,
  rows jsonb NOT NULL,
  report jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
