# Coupon API

API REST em Node.js + TypeScript (Fastify + SQLite) para gerenciamento e resgate concorrente de cupons de desconto.

## Requisitos

- Node.js 20+
- npm

## Como rodar

```bash
npm install
npm run dev
```

O servidor sobe por padrão em `http://localhost:3000` (configurável via `PORT` e `DB_PATH`).

Para build de produção:

```bash
npm run build
npm start
```

## Testes

```bash
npm run typecheck
npm test
```

## Endpoints principais

- `GET /health` — status da API
- `POST /coupons` — cria um cupom (`code`, `type`: `"percentage" | "fixed"`, `value`, `expiresAt?`, `maxUses?`, `maxUsesPerUser?`)
- `GET /coupons` — lista cupons
- `GET /coupons/:code` — consulta cupom por código
- `POST /coupons/:code/redeem` — resgata um cupom (`userId`, `orderTotal`, `orderId?`)
- `POST /coupons/redeem` — resgata um ou mais cupons juntos (`userId`, `orderTotal`, `codes`, `orderId?`)
