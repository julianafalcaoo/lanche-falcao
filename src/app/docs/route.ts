export const runtime = "nodejs";

const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>API do Lanche Falcão | Swagger UI</title>
  <link rel="stylesheet" href="/docs/assets/swagger-ui.css">
  <style>
    .docs-header { max-width: 1460px; margin: 0 auto; padding: 1.25rem 1.25rem 0; font: 1rem/1.5 system-ui, sans-serif; color: #24202e }
    .docs-header a { color: #5923a5 }
    .swagger-ui .auth-wrapper, .swagger-ui .authorization__btn { display: none }
  </style>
  <script defer src="/docs/assets/swagger-ui-bundle.js"></script>
  <script defer src="/docs/assets/init.js"></script>
</head>
<body>
  <main id="swagger-ui" aria-label="Documentação da API"></main>
</body>
</html>`;

export function GET() {
  return new Response(html, { headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  } });
}
