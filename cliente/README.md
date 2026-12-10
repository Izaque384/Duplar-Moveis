# Portal Duplar — 4 áreas

A área do cliente contém exclusivamente: Contratos, Notas fiscais, Meu projeto e Atendimento. A área é privada e exige autenticação; a antiga demonstração pública foi removida.

O acesso usa código temporário enviado pelo WhatsApp via PAZI, com dados privados no Neon e endpoints em Netlify Functions. A configuração de produção exige credenciais PAZI, o segredo OTP e DATABASE_URL.

A equipe acessa `/admin/` com credenciais administrativas próprias.
