ALTER TYPE "StatusPedido" ADD VALUE 'CANCELADO';
ALTER TABLE "Pedido" ADD COLUMN "pagamentoConfirmadoEm" TIMESTAMP(3);

-- A comparação com texto permite usar o estado novo na mesma migration.
ALTER TABLE "Pedido" DROP CONSTRAINT "Pedido_status_tipo_check",
  ADD CONSTRAINT "Pedido_status_tipo_check" CHECK (
    "status" IN ('PEDIDO_RECEBIDO', 'EM_PREPARACAO') OR
    ("tipo" = 'ENTREGA' AND "status" IN ('PRONTO', 'SAIU_PARA_ENTREGA', 'ENTREGUE')) OR
    ("tipo" = 'RETIRADA' AND "status" IN ('PRONTO_PARA_RETIRADA', 'RETIRADO')) OR
    ("status"::TEXT = 'CANCELADO' AND "formaPagamento" IS NOT DISTINCT FROM 'DINHEIRO' AND "statusPagamento" = 'CANCELADO')
  );

CREATE TABLE "Administrador" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "login" VARCHAR(80) NOT NULL,
  "senhaHash" VARCHAR(128) NOT NULL,
  "ativo" BOOLEAN NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX "Administrador_login_key" ON "Administrador" ("login");

CREATE TABLE "SessaoAdmin" (
  "tokenHash" CHAR(64) PRIMARY KEY,
  "adminId" UUID NOT NULL REFERENCES "Administrador"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "expiraEm" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "SessaoAdmin_adminId_idx" ON "SessaoAdmin" ("adminId");
CREATE INDEX "SessaoAdmin_expiraEm_idx" ON "SessaoAdmin" ("expiraEm");

CREATE TABLE "LimiteAdmin" (
  "chave" VARCHAR(80) PRIMARY KEY,
  "quantidade" INTEGER NOT NULL,
  "expiraEm" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "AlteracaoPedido" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "pedidoId" UUID NOT NULL REFERENCES "Pedido"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "adminId" UUID NOT NULL REFERENCES "Administrador"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "anterior" "StatusPedido" NOT NULL,
  "novo" "StatusPedido" NOT NULL,
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AlteracaoPedido_pedidoId_criadoEm_idx" ON "AlteracaoPedido" ("pedidoId", "criadoEm");

CREATE TABLE "RecebimentoDinheiro" (
  "pedidoId" UUID PRIMARY KEY REFERENCES "Pedido"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "adminId" UUID NOT NULL REFERENCES "Administrador"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "valorCentavos" INTEGER NOT NULL CHECK ("valorCentavos" > 0),
  "anterior" "StatusPagamento" NOT NULL CHECK ("anterior" = 'PENDENTE'),
  "novo" "StatusPagamento" NOT NULL CHECK ("novo" = 'APROVADO'),
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
