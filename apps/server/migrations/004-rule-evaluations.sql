CREATE TABLE IF NOT EXISTS rule_evaluations (thesis_id TEXT PRIMARY KEY REFERENCES theses(id), detail TEXT NOT NULL, evaluated_at INTEGER NOT NULL);
