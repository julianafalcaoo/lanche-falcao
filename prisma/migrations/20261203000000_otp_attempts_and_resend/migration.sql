ALTER TABLE "DesafioOtp"
  ADD COLUMN "tentativasIncorretas" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "ordemEnvio" BIGSERIAL NOT NULL;

-- Desafios emitidos com a política anterior têm contagem e ordem desconhecidas.
UPDATE "DesafioOtp"
SET "estado" = 'INVALIDADO'
WHERE "estado" IN ('PENDENTE', 'PROCESSANDO');

CREATE INDEX "DesafioOtp_telefone_ordemEnvio_idx"
  ON "DesafioOtp" ("telefone", "ordemEnvio");
