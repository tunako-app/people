-- People: sites, teams, job templates and the employee records.

CREATE TABLE sites (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  country text NOT NULL,
  time_zone text NOT NULL
);

CREATE TABLE teams (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  parent_id uuid REFERENCES teams (id),
  lead_id uuid,
  absence_alert_percent integer CHECK (absence_alert_percent BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- One name per parent; the top level counts as one parent.
CREATE UNIQUE INDEX teams_name_per_parent
  ON teams (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

CREATE TABLE job_templates (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  tasks jsonb NOT NULL DEFAULT '[]',
  software jsonb NOT NULL DEFAULT '[]',
  computer_profile text,
  vaults jsonb NOT NULL DEFAULT '[]',
  group_ids jsonb NOT NULL DEFAULT '[]'
);

CREATE TABLE employees (
  id uuid PRIMARY KEY,
  user_id text UNIQUE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated', 'active', 'left')),
  name text NOT NULL,
  email text,
  phone text,
  job_title text NOT NULL,
  type text NOT NULL DEFAULT 'employee' CHECK (type IN ('employee', 'intern', 'contractor', 'guest')),
  manager_id uuid REFERENCES employees (id),
  site_id uuid REFERENCES sites (id),
  contract_type text,
  start_date date NOT NULL,
  probation_end_date date,
  end_date date,
  -- The exact moment of a recorded departure (null: no departure recorded).
  ends_at timestamptz,
  departure_reason text,
  departure_immediate boolean NOT NULL DEFAULT false,
  departure_successors jsonb NOT NULL DEFAULT '{}',
  emergency_contact jsonb,
  personal_address text,
  needs_computer boolean NOT NULL DEFAULT false,
  sponsor_id uuid REFERENCES employees (id),
  job_template_id uuid REFERENCES job_templates (id) ON DELETE SET NULL,
  probation jsonb,
  contract_document jsonb NOT NULL DEFAULT '{"status":"none"}',
  welcome_folder_urn text,
  hr_folder_urn text,
  equipment_status text NOT NULL DEFAULT 'none' CHECK (equipment_status IN ('none', 'assigned', 'returned')),
  equipment_returned_at timestamptz,
  departure_closed_at timestamptz,
  photo bytea,
  photo_type text,
  photo_version integer NOT NULL DEFAULT 0,
  -- The id of the person in the system an import came from (the Entra object id).
  source_id text UNIQUE,
  validated_at timestamptz,
  validated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX employees_email ON employees (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX employees_manager ON employees (manager_id);

-- The teams of a person; position 0 is the primary team.
CREATE TABLE employee_teams (
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams (id),
  position integer NOT NULL,
  PRIMARY KEY (employee_id, team_id)
);

-- A change of teams or job that waits for its effective day.
CREATE TABLE pending_changes (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  effective_on date NOT NULL,
  team_ids jsonb,
  job_title text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);

-- Who holds the hr, dpo and director roles (mirrored as OpenFGA tuples on the organization).
CREATE TABLE role_assignments (
  role text NOT NULL CHECK (role IN ('hr', 'dpo', 'director')),
  user_id text NOT NULL,
  PRIMARY KEY (role, user_id)
);

CREATE TABLE access_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_id text NOT NULL,
  employee_id uuid,
  section text NOT NULL,
  action text NOT NULL CHECK (action IN ('view', 'edit', 'export'))
);
CREATE INDEX access_log_employee ON access_log (employee_id);
