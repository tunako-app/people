-- The status of the person's Tunako ID account as ID last reported it ('planned' on id.user.created, 'active'
-- on id.user.enabled), so the arrivals list says what ID says and not what People guessed at validation.
ALTER TABLE employees ADD COLUMN account_status text CHECK (account_status IN ('planned', 'active'));
UPDATE employees SET account_status = CASE WHEN status = 'active' THEN 'active' ELSE 'planned' END
  WHERE user_id IS NOT NULL;

-- The generic leave types were delivered in English: rename the ones nobody has renamed.
UPDATE leave_types SET name = 'Congés annuels' WHERE code = 'generic:yearly' AND name = 'Annual leave';
UPDATE leave_types SET name = 'Congé maladie' WHERE code = 'generic:sick' AND name = 'Sick leave';
UPDATE leave_types SET name = 'Congé sans solde' WHERE code = 'generic:unpaid' AND name = 'Unpaid leave';
