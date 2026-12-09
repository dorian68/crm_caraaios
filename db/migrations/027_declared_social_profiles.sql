-- Réseaux sociaux déclarés par une entreprise après revendication approuvée.
-- Les données restent séparées des faits administratifs et doivent être
-- présentées comme déclaratives après modération.
ALTER TABLE company_declared_overrides
  ADD COLUMN IF NOT EXISTS social_profiles JSONB NOT NULL DEFAULT '{}';
