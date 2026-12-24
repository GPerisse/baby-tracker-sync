# Baby Tracker

Diário compartilhado de rotina de bebê, offline-first e multiplataforma (Android e Web/PWA), com sincronização em tempo real entre cuidadores.

![React Native](https://img.shields.io/badge/React_Native-0.88-20232A?style=flat-square&logo=react&logoColor=61DAFB)
![Expo](https://img.shields.io/badge/Expo-58-000020?style=flat-square&logo=expo&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?style=flat-square&logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-expo--sqlite%20%7C%20sql.js-003B57?style=flat-square&logo=sqlite&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Auth%20%7C%20Postgres%20%7C%20Realtime-3ECF8E?style=flat-square&logo=supabase&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-3.2-6E9F18?style=flat-square&logo=vitest&logoColor=white)

## Visão geral

Cuidar de um recém-nascido envolve registros frequentes em horários variados, muitas vezes com pouca luz, uma mão ocupada ou conexão instável. O **Baby Tracker** resolve o acompanhamento compartilhado da rotina do bebê entre cuidadores em **Android** e **iOS/Web (PWA)**, garantindo registro instantâneo mesmo sem internet e sincronização em tempo real assim que a conexão retorna.

> **Evolução do projeto:** o aplicativo partiu de uma base local 100% offline em SQLite voltada para um único aparelho e evoluiu para uma arquitetura multiplataforma sincronizada em nuvem, preservando o armazenamento local como fonte imediata de leitura e escrita.

## Principais funcionalidades

- **Modo Dia e Noite:** alternância entre temas claro, escuro (conforto visual em madrugadas) e automático conforme o sistema.
- **Registro rápido de eventos:** amamentação (com cronômetro ativo e alternância de lados), mamadeira (ml / fl oz), troca de fralda, sono, bombeamento e notas livres, além de resumo de passagem de turno e visão de padrões/linha do tempo.
- **Login privado com vínculo automático de cuidador:** autenticação via Supabase Auth associando o usuário à sua família (`household_id`) e ao perfil de cuidador correspondente, com cache local da sessão para abertura offline.
- **Sincronização em tempo real:** escuta de alterações via Supabase Realtime nas tabelas da família (com fallback por polling) para refletir registros entre dispositivos em segundos.
- **Fila offline sem duplicação:** operações locais entram na tabela `sync_outbox` identificadas por `operation_id` único, permitindo reenvios idempotentes sem duplicar registros no servidor.
- **Resolução manual de conflitos:** quando dois dispositivos alteram o mesmo evento concorrentemente ou abrem cronômetros conflitantes, o conflito é isolado em `sync_conflicts` para o cuidador escolher explicitamente entre manter a versão local ou a remota.
- **Backup criptografado e exportação CSV:** exportação legível em CSV para consultas/pediatra e backup completo criptografado do histórico local.
- **PWA instalável no iOS e navegadores:** suporte a instalação na tela inicial (`manifest.json`, `apple-touch-icon`, meta tags `apple-mobile-web-app-capable` e Service Worker `sw.js`).

## Arquitetura e decisões técnicas

O aplicativo adota uma arquitetura modular **offline-first**: toda leitura e escrita acontece primeiro no banco SQLite local, garantindo resposta imediata na interface, enquanto o motor de sincronização propaga e recebe mudanças em segundo plano.

| Camada | Decisão técnica | Motivação |
| --- | --- | --- |
| **Banco local (Mobile e Web)** | `expo-sqlite` no Android e `sql.js` (WebAssembly) com persistência de snapshots em IndexedDB na Web, sob a mesma interface `SqliteExecutor` e migrações versionadas (`001_initial`, `002_sync`). | Compartilhar regras de negócio, consultas SQL e testes entre nativo e navegador sem duplicar camada de dados. |
| **Escrita e fila offline** | Fila serializada `WriteQueue` + tabela `sync_outbox` com `operation_id` e envio atômico via RPC Postgres (`sync_push_event`). | Evitar condições de corrida no SQLite, garantir idempotência em reenvios e gravar evento + detalhes (segmentos, volume, fralda) em transação única. |
| **Conflitos e tempo real** | Detecção de divergência por revisão (`base_revision` / `remote_revision`) em `sync_conflicts` + assinatura Supabase Realtime com debounce e pull incremental. | Impedir sobrescrita silenciosa de registros concorrentes e manter múltiplos cuidadores atualizados com baixo tráfego. |
| **Isolamento e segurança** | Autenticação Supabase Auth e isolamento lógico por `household_id` com **Row Level Security (RLS)** no Postgres. | Assegurar no próprio banco que cada conta acesse apenas os dados da sua família. |
| **Entrega Web / PWA** | Exportação estática via Expo Web (`dist/`) publicada na Vercel com `vercel.json` preservando `manifest.json`, `sw.js`, `sql-wasm.wasm` e ícones. | Permitir uso imediato no iOS via Safari/PWA sem depender de publicação na App Store. |

## Estrutura do projeto

```text
.
├── public/                 # Assets PWA (manifest.json, sw.js, sql-wasm.wasm, ícones)
├── src/
│   ├── app/                # Rotas Expo Router ((tabs), login, log, event/[id], conflicts, backup, handoff, settings)
│   ├── db/                 # Adaptadores SQLite nativo e Web (sql.js + IndexedDB), migrações e WriteQueue
│   ├── features/           # Regras de domínio: auth, children, logging, history, sync, time e units
│   ├── i18n/               # Textos e localização em pt-BR
│   ├── platform/           # Integrações de plataforma (Supabase client, storage seguro, backup/cripto, CSV, lembretes)
│   └── ui/                 # Tema Dia/Noite e componentes reutilizáveis
└── tests/                  # Testes automatizados com Vitest (db, domain, features e platform)
```

## Como executar localmente

### Pré-requisitos

- **Node.js 22.18+** (ou versão compatível da linha 22 com suporte nativo a SQLite usado pelos scripts e testes).
- Conta/projeto no **Supabase** caso queira testar login e sincronização em nuvem.

### Variáveis de ambiente

Crie um arquivo `.env` na raiz do projeto seguindo o formato de exemplo abaixo (nunca versione credenciais reais):

```env
# .env.example
EXPO_PUBLIC_SUPABASE_URL=https://SEU-PROJETO.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=SUA_CHAVE_PUBLICA
```

### Instalação e desenvolvimento

```sh
npm install
npm run db:seed
npm start
```

### Validação e testes

```sh
npm run typecheck
npm test
```

Para executar a verificação completa (seed do banco, checagem de tipos, testes unitários/integração e exportação de bundle Android):

```sh
npm run verify
```

### Build Web (PWA)

```sh
npm run web:build
```

O comando executa a preparação dos ativos web (`web:prepare`) e gera o bundle estático em `dist/`, pronto para deploy na Vercel.

## Build Android (Docker)

Para gerar um APK assinado em ambiente isolado, mantenha o Docker em execução e rode na raiz do projeto:

```sh
npm run apk
```

Em ambientes apenas com Docker e Bash, execute `bash scripts/android/build.sh`. O build roda em contêiner Linux descartável (reserve cerca de 12 GB livres na primeira execução; em Apple Silicon, habilite emulação `x86-64` no Docker Desktop), reinstala dependências via lockfile, regenera o banco inicial, executa `typecheck` e `test`, compila o release e assina o APK em um contêiner offline.

- **Saída:** `artifacts/BabyTracker.apk` e checksum `artifacts/BabyTracker.apk.sha256`.
- **Arquiteturas:** padrão `arm64-v8a` (API 24+). Para incluir dispositivos ARM 32-bit, defina `ANDROID_ABIS=arm64-v8a,armeabi-v7a` antes do comando.
- **Assinatura e atualizações:** o primeiro build cria `release.p12` e `password` em `~/.config/baby-tracker/` (alias `babytracker`). Guarde esses arquivos em local privado — eles são obrigatórios para atualizar instalações existentes sem perder dados locais. Ao trocar de máquina, aponte `BABY_TRACKER_KEY_DIR` para o diretório com esses arquivos e incremente `expo.android.versionCode` em `app.json` a cada nova versão distribuída.
